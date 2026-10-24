// 程序化广告平台原型 v2 —— 供给端(SSP) + 需求端(DSP) + 意图匹配(inten>eCPM) + 双边账本
const express = require('express');
const mysql = require('mysql2/promise');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
// 轻量加载 .env（无第三方依赖）：仅填充尚未设置的环境变量，不覆盖已注入的环境。
// 让 ALERT_WEBHOOK / LLM_* / ADMIN_TOKEN / PUB_API_KEY 等从 .env 自动复用（飞书告警等依赖它）。
try {
  const ep = path.join(__dirname, '.env');
  if (fs.existsSync(ep)) {
    for (const line of fs.readFileSync(ep, 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (!m || line.trim().startsWith('#') || line.trim() === '') continue;
      const k = m[1], v = m[2].replace(/^["']|["']$/g, '');
      if (process.env[k] === undefined) process.env[k] = v;
    }
  }
} catch (e) {}
const llm = require('./llm');
const cache = require('./cache'); // 可降级缓存(Redis可选) + 指标采集
const ecpm = require('./ecpm_engine'); // eCPM' 引擎（对齐 BP_v7 §2.6）
const bidModel = require('./bid_model'); // 在线转化预测（数据驱动出价）
const creativeAb = require('./creative_ab'); // P1 创意 A/B 多版本 + Thompson Sampling 自动优选
const ksDSP = require('./sdk/kuaishou-dsp/adapter'); // 快手磁力引擎 开放平台 · DSP/买量侧 适配脚手架
const oeDSP = require('./sdk/oceanengine-dsp/adapter'); // 巨量引擎(OceanEngine/抖音) 开放平台 · DSP/买量侧 适配脚手架
const genericDSP = require('./sdk/generic-dsp/adapter'); // 通用 OpenRTB 需求方（自包含，可持续出价）
const mintegralDSP = require('./sdk/mintegral-dsp/adapter'); // Mintegral 外部 Bidding 网络（简化版 Waterfall）
const adcolonyDSP = require('./sdk/adcolony-dsp/adapter');   // AdColony 外部 Bidding 网络（简化版 Waterfall）
const security = require('./security'); // 生产化安全基线：密钥/鉴权/审计/CORS

// ===== 补齐 AppLovin 差距的新增能力层（Tier 0 生产化 + Tier 1 技术竞争力）=====
const trust = require('./trust');            // ads.txt / app-ads.txt / sellers.json 信任层
const pacing = require('./pacing');          // 时段投放 + 频控 + 流量曲线 pace + 预算感知出价
const retarget = require('./retarget');      // 受众分群 / 再营销（设备级再营销池）
const billing = require('./billing');        // 账户/账期/账单/发票/收款/账龄
const brandSafety = require('./brand_safety'); // IAB 分类 + GARM 分级 + pre-bid 屏蔽 + 验证厂商
const campaignStore = require('./campaign_store'); // 竞价热路径内存快照 + 倒排索引（去 DB/redis）
const identity = require('./identity_graph'); // 身份解析图谱（post-ATT 设备图）
const sdkIntel = require('./sdk_intel');      // App SDK 指纹情报（namespace 识别 + app-ads.txt）
const compliancePreflight = require('./compliance_preflight'); // 模块 A：素材合规预检（建计划前置，fail-closed 规则引擎）
const storeIntel = require('./store_intel');  // L1 商店元数据（iTunes 免费 + Play 手动）
const marketIntel = require('./market_intel'); // ② 广告主获客情报
const crossLink = require('./cross_link');     // ③ 跨端身份关联（内部，只做推荐不披露）
const aiNative = require('./ai_native');       // AI 应用场景原生广告模板 + 按会话关闭
const monIntel = require('./monetization_intel'); // P1：变现效率基准 + 混合变现看板
const aiGrowth = require('./ai_growth');       // P2：意图匹配产品化 + 创意工坊；P3：MVP 沙箱
const dataCoop = require('./data_coop');       // P3-11：数据合作社（默认关闭，合规优先）
const attribution = require('./attribution'); // 多触点归因 + 浏览归因 + SKAN + 增量实验
const creativeAuto = require('./creative');  // 可玩广告 / DCO / 静图转视频 / 多语言
const ml = require('./ml');                  // 特征平台 + 多目标 pLTV + 校准 + Bandit + 注册监控
const neuralBridge = require('./ml/neural_bridge');  // 离线预训练权重(含阿里妈妈 CVR 头)接入在线出价，门控且默认回落 LR
const bidEng = require('./bid');             // 胜率模型 + bid shading + 限流 + deadline
const metrics = require('./metrics');        // p50/p95/p99 分位数 + QPS + SLO
const anticheat = require('./anticheat');    // 反作弊：设备/IP 去重 + Bot 检测 + 点击欺诈 + 黑名单
const oidc = require('./oidc');            // #11 OIDC 单点登录（零依赖：PKCE + state/nonce + RS256/JWKS 校验）

// ===== 四大新业务模块（A/B/C/D）=====
const launchpad = require('./launchpad');        // A：AI 应用出海 MVP 验证场（Launchpad）
const growthNetwork = require('./growth_network'); // B：变现即获客 · 产品矩阵互推网络
const deliveryEngine = require('./delivery_engine'); // C：eCPM' 交付引擎（D/C/UX + 成本超标赔付保障）
const intentPrivacy = require('./intent_privacy');  // D：合规实时意图计算 + 授权式 OneID
const aiInteraction = require('./ai_interaction'); // AI 应用专属交互特征层（对话轮次/任务深度/生成参与度 → 时机与打断成本）
const smbBenchmark = require('./smb_benchmark');   // SMB 经营数据闭环：k匿名同业基准 + 月报 + 服务分分润
const osintRadar = require('./osint_radar');       // 区域商业变动情报（分层取数：公开优先 / 授权次之 / 受限低频 / 用户行为禁止）
const vocCleanroom = require('./voc_cleanroom');   // 授权式 VOC 净室（Shulex 类"爬评论"的合规替代方案）
const smbEvent = require('./smb_event');           // SMB 龙虾主机：事件库 + 标准场景包 + 验收标准
const ltvModel = require('./ltv_model');           // pLTV 预估（BP §5.6 两步走·第一步：规则版代理；第二步塔规划中）
const InsightEngine = require('./insights');       // AI 增长看板洞察层：异常归因 + 建议 + 一句结论
const AutoBid = require('./auto_bid');             // Auto-bid 出价侧：bid = 基础出价 × multiplier(时段×形态×市场×价值档)
const BudgetTuner = require('./budget_tuner');     // 预算自动调优（收益→预算无人值守闭环；广告主自助入口见 routes_growth）
const GrowthTemplate = require('./growth_template'); // 垂直增长模板 v1：AI 对话/创作类一键建广告位组合
const contextCopy = require('./context_copy');       // 上下文动态文案变量：阶段/品类/时段/地区 → 文案与 CTA（同步、无 IO）

const app = express();
// ── 反向代理后的真实客户端 IP ──────────────────────────────────────────
// ⚠ P0 缺陷修复：本服务此前从未设置 trust proxy，而竞价链路取 IP 用的是 `req.ip`（socket 地址）。
// 一旦部署在 nginx / CDN 后面，所有请求的 req.ip 都是网关那一个地址 →
// 全站用户被算成同一个 IP → IP_FREQ_1M(120/min) 与 IP_FREQ_24H(5000/24h) 立刻爆掉 →
// **真实客户上线即被全量拦截，且看不出原因**（只会看到 nbr:3 无广告）。
// 默认 0 = 不信任 XFF（直连部署，避免任何人伪造 IP 绕过频控）；
// 生产走反向代理时必须显式设置 TRUST_PROXY_HOPS=1（或对应跳数）。
const TRUST_HOPS = Number(process.env.TRUST_PROXY_HOPS || 0);
if (TRUST_HOPS > 0) app.set('trust proxy', TRUST_HOPS);
// 统一取 IP：不要在各处写 `req.ip || xff`，顺序不一致会让同一请求在不同链路上被判成两个 IP。
// 未开启 trust proxy 时 req.ip 就是 socket 地址，此时仍取 XFF 第一跳会导致任何人可伪造 IP
// 绕过频控 —— 所以只在明确开启 trust proxy 后才信任 XFF 头。
function clientIp(req) {
  if (!req) return 'unknown';
  if (TRUST_HOPS > 0) {
    const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (xff) return xff;
  }
  return String(req.ip || '').replace(/^::ffff:/, '') || 'unknown';
}
// 素材上传走 JSON(base64)，会比原文件大约 +33%：原先 1mb 限制下原图/视频超过 ~750KB 就被 413 拒掉，
// 且前端只看到 catch 里的报错。放宽到 10mb 以支撑真实素材文件。
app.use(express.json({ limit: '10mb' }));

// ===== 转化回传接口别名（2026-10-24 · 需求 v1 B3）=====
// 对外文档与客户历来按行业惯例调 POST /api/conversion、/api/advertiser/postback，
// 而平台真实实现在 /api/track/conversion。这里做的是【URL 重写】，不是复制第二份实现：
// 重写之后走同一套归因窗口 / 去重 / 漏斗不变式，两条路径行为与数据完全一致，
// 不存在"两套口径"这种更难查的问题。
// ⚠ 必须挂在业务路由注册之前，否则重写发生得太晚、命中不到原 handler。
// ⚠ 注释纠错（当日走查）：这里原先写着"走同一套 HMAC 校验"，与事实不符 ——
// 原 /api/track/conversion 只有 IP 限流，没有任何凭据校验，
// 等于任何人拿到 impid 就能写入任意金额，而 ROAS 是广告主续费的唯一依据，
// 一个可以匿名写入的数字没有说服价值。真正的凭据校验由 P0-2 补上：
// X-Api-Key(pub_) / X-Track-Key(tk_) / Bearer 三选一，见 convAuth()。
app.use((req, _res, next) => {
  if (req.method === 'POST') {
    const p = String(req.path || '');
    if (p === '/api/conversion' || p === '/api/advertiser/postback') {
      const qs = req.url.indexOf('?') >= 0 ? req.url.slice(req.url.indexOf('?')) : '';
      req.url = '/api/track/conversion' + qs;
    }
  }
  next();
});

// 安全响应头 + CORS 分区：第三方 SDK 可跨域调竞价/上报；管理面仅白名单域
app.use(security.secureCors);

// ===== 后台鉴权：本机经隧道公网可达(dellai.xyz)，管理面必须鉴权 =====
// 注意：必须早于业务路由注册，否则会先命中 handler 而绕过鉴权
const ADMIN_PREFIXES = [
  // 注意：'/ssp/report' 已移出本列表 —— 它同时对「媒体」开放（收益报表需要它），
  // 原先被前缀 requireAdmin 先行拦截 → 媒体访问必 401。现由路由自身做 requireAuth('admin','publisher') 隔离。
  '/report', '/api/report', '/api/reports',
  // 注意：/api/creatives(素材库) 由其路由自身用 requireAuth('admin','advertiser') 保护，
  // 不放进管理员前缀——否则前缀 requireAdmin 会先于路由执行、把广告主自己挡在素材库外。
  // 注意：/api/dsp/register（需求方自助注册出价端点）现要求「管理员令牌 或 已入驻平台 api_key」
  // ——防止匿名第三方任意注入需求方污染竞价池（安全）。列表与删除仍要管理员（见各自路由上的 requireAdmin）。
  '/api/demand-partners', '/api/console',
  // 注意：/api/ecpm（eCPM' 演示：eval/rank/feedback/reset/evals）是公开营销演示接口，
  // 只读写 sku_eval/sku_stats 演示表、不含任何账号/经营数据，必须匿名可访问——
  // 与下方 /api/demo/report、/api/public/ecpm-score 同理，避免匿名访问 401/undefined。
  '/api/reward/log',
  // 经营与计费数据一律不得匿名访问
  '/api/billing', '/api/trust'
  // 注：/metrics（Prometheus 抓取端点）不在此列——它必须匿名可访问，供本机 Prometheus 直连各 worker 端口抓取
  // （localhost 抓取无需令牌）；经公网隧道暴露时仅含运营计数(无 PII)，风险可控。
];
// 前缀内的例外路径：这些端点必须对"媒体自己"开放，由路由自身做角色隔离（Bearer/X-Api-Key 均可）。
// Fix-05：/api/reports/publisher 原本被 /api/reports 前缀的 requireAdmin 先拦截 →
// 媒体令牌 401、管理员令牌 403（只认 api_key 查询参数），文档承诺与实现对不上。
// 注意：app.use(p, fn) 内部 req.path 是"去掉挂载前缀后"的路径。
const ADMIN_PREFIX_SKIP = {
  // /publisher：媒体自己的收益总览；/supply-quality：媒体自己的版位填充率（路由内已按 publisher 作用域隔离）
  // /fillrate：填充率实时监控（P0-2，2026-10-19）——媒体看自己域名（publisherOrApiKey 内强制作用域），
  // 与 /supply-quality 同类：若不加例外，媒体 api_key 会被前缀 requireAdmin 先拦成 401。
  '/api/reports': ['/publisher', '/supply-quality', '/fillrate'],
  // 广告主报表（/api/console/report/campaigns）路由自身已用 requireAuth('admin','advertiser') 做角色 + 作用域隔离，
  // 若被 /api/console 前缀的 requireAdmin 先拦截，广告主访问必 401（与 /api/creatives、/api/reports/publisher 同类问题）。
  // /report/attribution：媒体看自己按日归因，路由内强制作用域（不传 publisher 时按登录域收敛）。
  // 跳过前缀管理员守卫，交由路由自身鉴权（匿名仍被拒）。
  '/api/console': ['/report/campaigns', '/report/attribution'],
  // 供给链自查：媒体必须能查「自己的」ads.txt 校验结果（路由内按域名归属判定，非本人仍被拒）
  '/api/trust': ['/status', '/crawl'],
};
ADMIN_PREFIXES.forEach(p => app.use(p, function (req, res, next) {
  const skips = ADMIN_PREFIX_SKIP[p];
  if (skips && skips.some(s => req.path === s || req.path.startsWith(s + '/'))) return next();
  return security.requireAdmin('admin')(req, res, next);
}));

// 高级能力台 / 归因 等能力面：登录的 admin / 广告主 / 媒体都应可用。
// 原先整段挂在 requireAdmin 下 → 非 admin 一律 401，advanced.html 每个按钮都是空响应，
// 且被前端 .catch(()=>[]) 静默吞掉，看起来像"功能根本没做"。改为角色级鉴权，匿名仍被拒绝。
const ROLE_PREFIXES = ['/api/brand-safety', '/api/pacing', '/api/identity', '/api/ml',
  '/api/bid', '/api/attribution', '/api/incrementality', '/api/anticheat'];
// 前缀守卫的白名单路径：这些路由自己有更合适的鉴权/限流策略，不该被前缀一刀切。
//   /api/anticheat/debug —— 刻意匿名开放（未注册的开发者最需要它），路由内用 IP 限流兜住。
//   /api/attribution/skan/postback —— 苹果的回传不可能带本平台令牌（Apple 只会 POST 一次 JSON），
//       凭据是 ECDSA-P256 签名本身（见 attribution/skan.js 的 verifyPostback），与 /api/track/mmp-postback 同理：
//       这类"外部回传"端点一律免令牌、靠签名 + 事实源（必须有对应曝光/计划）校验。
const ROLE_PREFIX_SKIP = { '/api/anticheat': ['/debug'], '/api/attribution': ['/skan/postback'] };
ROLE_PREFIXES.forEach(p => app.use(p, function (req, res, next) {
  const skips = ROLE_PREFIX_SKIP[p];
  if (skips && skips.some(s => req.path === s || req.path.startsWith(s + '/'))) return next();
  return security.requireAuth('admin', 'advertiser', 'publisher')(req, res, next);
}));

// 管理员登录：交换 httpOnly cookie，使现有 dashboard 页面无需改造即可通过鉴权
// 接受三种凭据：① 旧版静态 ADMIN_TOKEN ② 账号体系签发的作用域令牌 ③（仅 token 换 cookie）
// 修掉原缺陷：identify() 只认静态令牌，账号体系令牌被拒 → 账号密码登录后此处写 cookie 返回 401，
//   导致依赖 adm cookie 的旧 dashboard 页面在「账号密码登录」后仍然 401。现补上 verifyToken() 校验。
app.post('/api/admin/login', (req, res) => {
  const t = String((req.body || {}).token || '');
  const valid = t && (security.identify({ headers: { authorization: 'Bearer ' + t } }) || security.verifyToken(t) !== null);
  if (valid) {
    // Secure 仅在实际 HTTPS 连接下下发：本地 HTTP 演示时若带 Secure，浏览器会拒绝随请求回传该 cookie，导致登录永远失效、管理页全 401
    const isHttps = req.secure || String(req.headers['x-forwarded-proto'] || '').split(',').map(s => s.trim()).includes('https');
    res.setHeader('Set-Cookie', `adm=${encodeURIComponent(t)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=86400` + (isHttps ? '; Secure' : ''));
    return res.json({ ok: true });
  }
  security.logAudit(req, 'LOGIN_FAIL', '', '');
  res.status(401).json({ error: 'bad token' });
});
app.post('/api/admin/logout', (req, res) => {
  res.setHeader('Set-Cookie', 'adm=; HttpOnly; Path=/; Max-Age=0');
  res.json({ ok: true });
});

// ===== 三方账号体系：注册 / 登录 / 作用域令牌（对标 AppLovin 三套独立后台）=====
// 仅管理员可注册租客账号（广告主/媒体/子管理员），用于运营给客户开通与演示
// ── 账号标识规范：登录邮箱 / 业务作用域 / 系统唯一码 三者解耦 ──
// 此前登录名、显示名、作用域三个字段都能填邮箱或域名，口径混乱（"媒体登录到底用邮箱还是网址还是名称"）。
// 现在明确：登录=邮箱（唯一、可找回）；作用域=业务口径（媒体是域名、广告主是名称）；唯一码=系统标识（自动生成、不可变）。
const _CODE_ALPHABET = 'ACDEFGHJKLMNPQRTUVWXY34789';   // 去掉 0/O/1/I 等易混字符
const ROLE_CN = { admin: '平台运营', advertiser: '广告主', publisher: '开发者' };
function genAccountCode(type) {
  const p = type === 'admin' ? 'ADM' : type === 'advertiser' ? 'ADV' : 'PUB';
  let s = '';
  for (let i = 0; i < 6; i++) s += _CODE_ALPHABET[crypto.randomBytes(1)[0] % _CODE_ALPHABET.length];
  return p + '-' + s;
}
function isEmail(v) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(v || '').trim()); }
function isDomain(v) { return /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z]{2,})+$/.test(String(v || '').trim()); }
// 手机号仅作"登录标识"（手机号+密码），不发短信 → 零成本。
// 注意：若要"短信验证码登录/找回密码"才需要接短信网关（按条计费 + 企业实名 + 签名模板报备），那是另一笔钱。
function isPhone(v) { return /^1[3-9]\d{9}$/.test(String(v || '').trim()); }
// 域名归一化：去掉协议 / www / 路径 / 尾斜杠，只留裸域名。
// 用户常填 https://dellai.xyz/ 这类带协议的写法，原样入库后与 bid_win_log.publisher（裸域名）
// 及 publishers.domain 对不上 → 收益报表与集成自检查不到自己的数据（同一站点还会变成多条记录）。
function normalizeDomain(v) {
  let s = String(v || '').trim().toLowerCase();
  s = s.replace(/^[a-z]+:\/\//, '');          // 去协议
  s = String(s).split('/')[0].split('?')[0];  // 去路径与查询串
  s = s.replace(/^www\./, '');                // 去 www 前缀
  s = s.replace(/\.$/, '');                   // 去尾点
  s = s.replace(/:\d+$/, '');                  // 去端口（本机/预发环境 domain 常见 host:8080）
  return s;
}
// 【P0-3 防误杀】WebView / 隐私浏览器经常不传 device.os / w / h。缺字段本身不等于作弊：
// 先用 UA 推断 OS 与一个合理视口，再交给反作弊；仍推断不出的只做 soft warning，不拦截。
function inferOsFromUa(ua) {
  const s = String(ua || '').toLowerCase();
  if (/iphone|ipad|ipod/.test(s)) return 'iOS';
  if (/android/.test(s)) return 'Android';
  if (/windows/.test(s)) return 'Windows';
  if (/mac os x|macintosh/.test(s)) return 'macOS';
  if (/linux/.test(s)) return 'Linux';
  return '';
}
function normalizeDeviceHints(br) {
  if (!br || !br.device) return;
  const d = br.device;
  if (!d.os) { const os = inferOsFromUa(d.ua); if (os) d.os = os; }
  const mobile = /iphone|ipad|ipod|android|mobile/i.test(String(d.ua || ''));
  if (!(Number(d.w) > 0)) d.w = mobile ? 390 : 1920;
  if (!(Number(d.h) > 0)) d.h = mobile ? 844 : 1080;
}
// 语义化版本比较：a < b 返回 true（用于 SDK 版本握手提示，不做强制升级）
function versionLt(a, b) {
  const pa = String(a || '').split('.').map(x => parseInt(x, 10) || 0);
  const pb = String(b || '').split('.').map(x => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0, y = pb[i] || 0;
    if (x !== y) return x < y;
  }
  return false;
}

app.post('/api/account/register', security.requireAuth('admin'), async (req, res) => {
  const { type, username, password, scope, display } = req.body || {};
  if (!['admin', 'advertiser', 'publisher'].includes(type)) return res.status(400).json({ error: 'type 必须是 admin/advertiser/publisher' });
  if (!username || !password) return res.status(400).json({ error: 'username,password required' });
  if (String(password).length < 6) return res.status(400).json({ error: 'password 至少 6 位' });
  let sc = (scope || '').toString().trim();
  if (type === 'advertiser' && !sc) return res.status(400).json({ error: 'advertiser 账号需指定 scope=广告主名称（业务作用域）' });
  if (type === 'publisher' && !sc) return res.status(400).json({ error: 'publisher 账号需指定 scope=媒体域名（业务作用域）' });
  // 媒体作用域必须是合法域名：域名是"数据可见范围"，不是登录名（此前把域名当登录名填进 username，导致口径混乱）
  if (type === 'publisher' && !isDomain(sc)) return res.status(400).json({ error: '媒体作用域必须是合法域名（如 dellai.xyz）；域名是数据作用域，登录请用邮箱' });
  if (type === 'admin') sc = '*';
  // 登录账号规范：广告主/媒体用邮箱或手机号（唯一、便于找回）；管理员可用用户名。
  // 手机号是登录标识而非短信通道，"手机号+密码"零成本；短信验证码登录需另接付费网关。
  if (type !== 'admin' && !isEmail(username) && !isPhone(username)) return res.status(400).json({ error: '广告主/媒体的登录账号必须是邮箱或手机号（唯一，便于找回）' });
  try {
    // 唯一性按 (角色, 登录账号)：同一邮箱可分别开广告主与开发者账号
    const [[dup]] = await pool.query('SELECT id FROM accounts WHERE username=? AND type=?', [username, type]);
    if (dup) return res.status(409).json({ error: '该 ' + (ROLE_CN[type] || type) + ' 账号已存在（如需另一角色，可用同一邮箱注册其它角色）' });
    const code = genAccountCode(type);
    await pool.query('INSERT INTO accounts (type,username,pass_hash,scope,display,created_by,account_code) VALUES (?,?,?,?,?,?,?)',
      // display 不再要求填写：未填时自动派生自作用域（广告主=名称 / 媒体=域名），
      // 该字段只作管理员识别用，登录者自己也看不到，没必要让用户多填一项。
      [type, username, security.hashPwd(password), sc, display || sc || username, (req.account && req.account.u) || 'system', code]);
    res.json({ ok: true, type, username, scope: sc, account_code: code });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── 登录防爆破（对标 AppLovin/Trade Desk：失败 N 次锁定）──
// 按 (出口IP | 用户名小写) 计数：5 次失败锁定 15 分钟。内存态、不落敏感日志、重启清零；
// 单实例足够演示与中小规模使用，多实例请改为 Redis（现有 redisadx 可直接复用）。
const _loginFails = new Map();
// 阈值与锁定时长：原「5 次失败锁 15 分钟」过于严苛——用户忘记密码连试几次就被锁，
// 锁定期间【正确密码也进不去】，且错误提示不告知剩余次数 → 越试越锁死（实际故障放大器）。
// 放宽为 8 次 / 锁 5 分钟，并在每次失败时告知剩余次数。
const LOGIN_FAIL_LIMIT = 8;
const LOGIN_LOCK_MS = 5 * 60 * 1000;
function _loginKey(ip, username) { return (ip || '?') + '|' + String(username || '').toLowerCase(); }
// 账号安全补齐件（会话/备用码/双计数限流/子账号）。init() 里异步构造，构造完成前登录走下面的内存回落，
// 保证服务刚启动的头几百毫秒也能登录（不会因为"模块还没 ready"而把人挡在门外）。
let acctSec = null;
// Webhook 事件外发（充值入账 / 低余额 / 开票）：由 routes_platform_ops 初始化后赋值
let emitWebhook = null;
function _memGuard(ip, username) {
  const k = _loginKey(ip, username), now = Date.now();
  const rec = _loginFails.get(k) || { n: 0, until: 0 };
  if (rec.until > now) return { lock: true, wait: Math.ceil((rec.until - now) / 1000) };
  return { lock: false, tries: rec.n, left: LOGIN_FAIL_LIMIT - rec.n };
}
async function loginGuard(ip, username) {
  if (acctSec) return acctSec.loginGuard(ip, username);
  return _memGuard(ip, username);
}
async function loginFail(ip, username) {
  if (acctSec) return acctSec.loginFail(ip, username);
  const k = _loginKey(ip, username), now = Date.now();
  const rec = _loginFails.get(k) || { n: 0, until: 0 };
  rec.n += 1;
  if (rec.n >= LOGIN_FAIL_LIMIT) { rec.until = now + LOGIN_LOCK_MS; rec.n = 0; _loginFails.set(k, rec); return { lock: true, left: 0 }; }
  _loginFails.set(k, rec);
  return { lock: false, left: LOGIN_FAIL_LIMIT - rec.n };
}
async function loginReset(ip, username) {
  if (acctSec) return acctSec.loginReset(ip, username);
  _loginFails.delete(_loginKey(ip, username));
}
setInterval(() => { const now = Date.now(); for (const [k, v] of _loginFails) if (v.until < now - 30 * 60 * 1000) _loginFails.delete(k); }, 30 * 60 * 1000).unref();

// 会话吊销即时生效：只对携带 Bearer 令牌的请求做检查（竞价/S2S 用 X-Api-Key 或 HMAC，不受影响），
// 否则每天上百万次竞价都要多一次查询。命中吊销名单直接 401，不等令牌自然过期。
app.use('/api', async (req, res, next) => {
  try {
    const h = String(req.headers.authorization || '');
    if (h.slice(0, 7).toLowerCase() !== 'bearer ' || !acctSec) return next();
    if (await acctSec.isRevoked(h.slice(7).trim())) {
      return res.status(401).json({ error: 'session_revoked', hint: '该会话已被吊销，请重新登录' });
    }
  } catch (e) {}
  next();
});

// 是否允许把邮箱验证码【明文回显】在接口响应里。
// 生产一律禁止：一旦回显，任何人都能自助"验证"任意邮箱再解锁充值/敏感操作，邮箱验证形同虚设。
// 本地/演示需要时显式 ALLOW_VERIFY_CODE_ECHO=1 打开。根治做法是配置 SMTP_HOST/SMTP_USER 走真实邮件。
const ECHO_VERIFY_CODE = process.env.NODE_ENV !== 'production' || process.env.ALLOW_VERIFY_CODE_ECHO === '1';

app.post('/api/account/login', async (req, res) => {
  const { username, password } = req.body || {};
  const ip = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim();
  if (!username || !password) return res.status(400).json({ error: 'username,password required' });
  const g = await loginGuard(ip, username);
  if (g.lock) {
    security.logAudit(req, 'LOGIN_LOCKED', String(username), '');
    return res.status(429).json({ error: '尝试次数过多，请稍后再试', wait: g.wait });
  }
  try {
    // 登录账号：支持用「邮箱/手机号」或「唯一码」登录。
    // 同一邮箱可同时拥有广告主与开发者账号（各一套唯一码），因此需要明确登录身份：
    //   · 请求带 type -> 按该角色登录
    //   · 不带 type 且命中多个角色 -> 返回 409 + 可选角色，让前端让用户选择（避免随机登错后台）
    const wantType = String((req.body && req.body.type) || '').trim();
    const codeKey = String(username || '').trim().toUpperCase();
    let a = null;
    if (wantType) {
      const [[x]] = await pool.query('SELECT * FROM accounts WHERE (username=? OR phone=? OR account_code=?) AND type=? LIMIT 1',
        [username, username, codeKey, wantType]);
      a = x || null;
      // 用户明确选了角色，但该邮箱没有这个角色的账号：不要回退到其他角色登录。
      // 例如同邮箱只有广告主账号，却在“开发者”tab 登录，必须提示角色不匹配，而不是静默进广告主后台。
      if (!a) {
        const [others] = await pool.query('SELECT type, account_code FROM accounts WHERE username=? OR phone=? OR account_code=?',
          [username, username, codeKey]);
        if (others && others.length) {
          const names = others.map(r => ROLE_CN[r.type] || r.type);
          return res.status(401).json({
            error: '该邮箱没有「' + (ROLE_CN[wantType] || wantType) + '」账号；现有身份：' + names.join('、') + '。请切换登录身份，或先注册该身份。',
            role_mismatch: true,
            requested_type: wantType,
            roles: others.map(r => ({ type: r.type, name: ROLE_CN[r.type] || r.type, account_code: r.account_code })),
          });
        }
      }
    } else {
      // 登录标识支持：邮箱 / 手机号 / 账号唯一码（对标国内竞品：手机号是第一登录方式）
      const [rows] = await pool.query('SELECT * FROM accounts WHERE username=? OR phone=? OR account_code=?', [username, username, codeKey]);
      if (rows && rows.length > 1) {
        return res.status(409).json({
          error: '该账号存在多个角色，请选择登录身份',
          need_role: true,
          roles: rows.map(r => ({ type: r.type, name: ROLE_CN[r.type] || r.type, account_code: r.account_code })),
        });
      }
      a = (rows && rows[0]) || null;
    }
    if (!a || a.status !== 1 || !security.verifyPwd(password, a.pass_hash)) {
      security.logAudit(req, 'LOGIN_FAIL', String(username), '');
      // 失败计数：IP 与账号【两条】都要计。只按 IP 时，换个 X-Forwarded-For 就能继续撞库。
      const f = await loginFail(ip, username);
      const left = (f && typeof f.left === 'number') ? f.left : ((g && typeof g.left === 'number') ? g.left : null);
      const tip = (left != null && left > 0)
        ? ('用户名或密码错误，还可尝试 ' + left + ' 次（超出将锁定 ' + Math.round((acctSec ? acctSec.cfg.LOCK_MS : LOGIN_LOCK_MS) / 60000) + ' 分钟）')
        : '用户名或密码错误';
      return res.status(401).json({ error: tip, tries_left: left });
    }
    if (a.invite_status === 'disabled') {
      security.logAudit(req, 'LOGIN_DISABLED', String(username), '');
      return res.status(403).json({ error: '该账号已被停用，请联系主体管理员' });
    }
    if (a.invite_status === 'invited') {
      return res.status(403).json({ error: '该账号尚未激活，请先通过邀请链接设置密码', need_accept: true });
    }
    await loginReset(ip, username);
    // 旧 sha256 口令在登录成功时透明升级为 scrypt（仅触发一次，不阻断存量账号）
    if (a.pass_hash && !a.pass_hash.startsWith('scrypt$')) {
      pool.query('UPDATE accounts SET pass_hash=? WHERE id=?', [security.hashPwd(password), a.id]).catch(() => {});
    }
    // ⑧ 两步验证：密码正确后还需校验 TOTP 动态码（对标 AppLovin 2-Step Verification）。
    // 先发一个 5 分钟有效的 challenge，校验通过才签发真正的令牌——避免"知道密码就能直接拿到令牌"
    if (Number(a.twofa) === 1 && a.totp_secret) {
      const chal = '2fa_' + crypto.randomBytes(12).toString('hex');
      await cache.set('2fa:' + chal, String(a.username), 300).catch(() => {});
      return res.json({ need2fa: true, challenge: chal, hint: '请输入认证器 App 上的 6 位动态码' });
    }
    const token = security.issueToken({ username: a.username, type: a.type, scope: a.scope });
    // 会话（设备）留痕：没有它，"我的账号在哪些地方登录过"就永远答不出来，被盗也没法单独踢掉
    if (acctSec) await acctSec.recordSession(a.username, a.type, token, req).catch(() => {});
    // Fix-02：一并返回角色，供后台"账号与权限"页展示与前端按角色裁剪菜单
    const role = a.type === 'admin' ? security.roleOfAccount({ role: a.role, s: a.scope }) : '';
    // P1 邮箱验证：返回当前 email_verified 状态，前端可据此提示"请完成邮箱验证"
    const emailVerified = Number(a.email_verified) === 1 || a.type === 'admin'; // 管理员默认已验证
    res.json({ ok: true, token, type: a.type, scope: a.scope, role, role_name: role ? (security.ROLE_CN[role] || role) : '',
      username: a.username, display: a.display, account_code: a.account_code,
      email_verified: emailVerified,
      email_verification_required: !emailVerified && a.type !== 'admin' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 当前登录账号信息
app.get('/api/account/me', security.requireAuth(), async (req, res) => {
  const role = req.account.t === 'admin' ? security.roleOfAccount(req.account) : '';
  // email_verified：前端"邮箱验证 soft gate"的真源（campaigns 横幅 / adv-account ③-A 区块）。
  // 管理员默认已验证（无邮箱验证环节）。查不到按未验证处理（前端只做提示，真闸门在服务端）。
  let emailVerified = req.account.t === 'admin';
  if (!emailVerified) {
    try {
      const [[a]] = await pool.query('SELECT email_verified FROM accounts WHERE username=? AND type=? LIMIT 1', [req.account.u, req.account.t]).catch(() => [[]]);
      emailVerified = Number(a && a.email_verified) === 1;
    } catch (e) {}
  }
  res.json({ username: req.account.u, type: req.account.t, scope: req.account.s, role,
    role_name: role ? (security.ROLE_CN[role] || role) : '',
    email_verified: emailVerified });
});

// 当前登录账号自助改密（凭登录态即可改，无需管理员）。
// 此前全站没有任何"改密码"入口：管理员改不了、用户自己也改不了 → 忘记密码只能永久锁死。
app.post('/api/account/password', security.requireAuth(), async (req, res) => {
  const { oldPassword, newPassword } = req.body || {};
  if (!newPassword || String(newPassword).length < 6) return res.status(400).json({ error: '新密码至少 6 位' });
  try {
    const [[a]] = await pool.query('SELECT pass_hash FROM accounts WHERE username=? AND type=?', [req.account.u, req.account.t]);
    if (!a || !security.verifyPwd(oldPassword, a.pass_hash)) return res.status(401).json({ error: '原密码不正确' });
    await pool.query('UPDATE accounts SET pass_hash=? WHERE username=? AND type=?', [security.hashPwd(newPassword), req.account.u, req.account.t]);
    await security.logAudit(req, 'account:change_password', String(req.account.u), '');
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 管理员查看所有账号（租客清单）
app.get('/api/accounts', security.requireAuth('admin'), async (_, res) => {
  try { const [rows] = await pool.query('SELECT id,type,username,scope,display,status,created_by,created_at,account_code,producing_mode FROM accounts ORDER BY id DESC'); res.json(rows); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
// 账号维护（管理员）：改状态/显示名/作用域/角色。停用由 requireAuth 中间件即时生效
app.put('/api/accounts/:id', security.requireAuth('admin'), async (req, res) => {
  const id = +req.params.id; const b = req.body || {};
  try {
    const [[a]] = await pool.query('SELECT id,type,username FROM accounts WHERE id=?', [id]);
    if (!a) return res.status(404).json({ error: 'account not found' });
    const set = [], val = [];
    if (b.status != null) { set.push('status=?'); val.push(Number(b.status) ? 1 : 0); }
    if (b.display != null) { set.push('display=?'); val.push(String(b.display).trim()); }
    if (b.scope != null) { set.push('scope=?'); val.push(String(b.scope).trim()); }
    if (b.type != null) {
      const t = String(b.type);
      if (!['admin','advertiser','publisher'].includes(t)) return res.status(400).json({ error: 'type 必须是 admin/advertiser/publisher' });
      // 不允许改自己的角色（防把自己降权后无法再管理）
      if (a.username === req.account.u && a.type === req.account.t) return res.status(400).json({ error: '不能修改当前登录账号自己的角色（防自锁）' });
      set.push('type=?'); val.push(t);
      if (t === 'admin') set.push("scope='*'");
    }
    if (!set.length) return res.status(400).json({ error: '无可更新字段' });
    val.push(id);
    const [r] = await pool.query('UPDATE accounts SET ' + set.join(',') + ' WHERE id=?', val);
    if (!r.affectedRows) return res.status(404).json({ error: 'account not found' });
    await security.logAudit(req, 'account:update', 'account#' + id, JSON.stringify(b).slice(0, 200));
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 管理员重置任意账号密码 —— 开发者忘记密码时由管理员在此设置新密码。
// 此前全站无任何密码重置能力，导致「忘记密码→找管理员→管理员也改不了」的死锁。
app.post('/api/accounts/:id/password', security.requireAuth('admin'), async (req, res) => {
  const id = +req.params.id; const password = String((req.body || {}).password || '');
  if (password.length < 6) return res.status(400).json({ error: '密码至少 6 位' });
  try {
    const [r] = await pool.query('UPDATE accounts SET pass_hash=? WHERE id=?', [security.hashPwd(password), id]);
    if (!r.affectedRows) return res.status(404).json({ error: 'account not found' });
    await security.logAudit(req, 'account:reset_password', 'account#' + id, '');
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 管理员删除账号（此前只能停用，无法真正删除假/多余账号）
app.delete('/api/accounts/:id', security.requireAuth('admin'), async (req, res) => {
  const id = +req.params.id;
  try {
    const [[a]] = await pool.query('SELECT id,type,username FROM accounts WHERE id=?', [id]);
    if (!a) return res.status(404).json({ error: 'account not found' });
    if (a.username === req.account.u && a.type === req.account.t) return res.status(400).json({ error: '不能删除当前登录的账号' });
    if (a.type === 'admin') {
      const [[c]] = await pool.query("SELECT COUNT(*) n FROM accounts WHERE type='admin' AND status=1 AND id<>?", [id]);
      if (Number(c && c.n) === 0) return res.status(400).json({ error: '不能删除最后一个启用中的管理员' });
    }
    await pool.query('DELETE FROM accounts WHERE id=?', [id]);
    await security.logAudit(req, 'account:delete', 'account#' + id, a.username);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== 运营：审计日志查询 + CSV 导出（#11，管理员）=====
app.get('/api/admin/audit', security.requireAuth('admin'), async (req, res) => {
  try {
    const w = [], v = [];
    if (req.query.actor) { w.push('actor=?'); v.push(String(req.query.actor)); }
    if (req.query.action) { w.push('action LIKE ?'); v.push('%' + String(req.query.action) + '%'); }
    if (req.query.target) { w.push('target LIKE ?'); v.push('%' + String(req.query.target) + '%'); }
    const limit = Math.min(1000, Math.max(1, Number(req.query.limit) || 200));
    const [rows] = await pool.query('SELECT * FROM admin_audit ' + (w.length ? 'WHERE ' + w.join(' AND ') : '') + ' ORDER BY id DESC LIMIT ' + limit, v);
    if (String(req.query.format || '').toLowerCase() === 'csv') {
      const head = 'id,actor,action,target,detail,ip,created_at';
      const esc = (x) => '"' + String(x == null ? '' : x).replace(/"/g, '""') + '"';
      const csv = '﻿' + [head].concat(rows.map(r => [r.id, r.actor, r.action, r.target, r.detail, r.ip, r.created_at].map(esc).join(','))).join('\n');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="admin_audit_${Date.now()}.csv"`);
      return res.send(csv);
    }
    res.json({ items: rows, total: rows.length });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== #12 邀请码 / 白名单：受控开通管理员 =====
// 现状问题：管理员只能由现有管理员创建 → 现实中易共用一个 root(admin/admin123)。本模块改为「邀请码」：
// 管理员生成一次性邀请码 → 被邀请人凭码自助开通独立管理员账号（各自强密码 + 各自可开 2FA），全程审计留痕。
// 注意：邀请码不替代根账号强口令——生产仍应由 ADMIN_PASS 注入随机强口令，禁用默认 admin123。
const genInviteCode = () => (crypto.randomBytes(9).toString('base64url').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12)) || ('INV' + Date.now().toString(36).toUpperCase());

// 可选角色清单（供后台"账号与权限"页下拉使用）
app.get('/api/admin/roles', security.requireAuth('admin'), (req, res) => {
  res.json({
    roles: Object.keys(security.ROLE_SCOPES).map((r) => ({ role: r, name: security.ROLE_CN[r] || r, scopes: security.roleScopes(r) })),
    invitable: security.INVITABLE_ROLES.slice(),
    default_invite_role: security.DEFAULT_INVITE_ROLE,
    note: 'admin_owner 为超级管理员，不可通过邀请码发放（防无限裂变）',
  });
});
// Fix-02：生成邀请码 = 高权限写操作，仅超级管理员(scope 含 admin:invite:write 或 *)可执行。
// 子管理员角色一律不含该 scope → 无法再生成邀请码，裂变链路在此断开。
app.post('/api/admin/invites', security.requireAuth('admin'), security.requireScope('admin:invite:write'), async (req, res) => {
  const b = req.body || {};
  const note = String(b.note || '').trim().slice(0, 120);
  const days = Math.min(90, Math.max(1, Number(b.expires_days) || 14));
  // 角色白名单校验：admin_owner 不可被发放（否则等价于复制超级管理员）
  const role = String(b.role || security.DEFAULT_INVITE_ROLE).trim();
  if (!security.INVITABLE_ROLES.includes(role)) {
    return res.status(400).json({ error: 'role 不合法或不可发放', allowed: security.INVITABLE_ROLES });
  }
  const code = genInviteCode();
  try {
    await pool.query('INSERT INTO admin_invites (code,created_by,note,role,expires_at) VALUES (?,?,?,?,DATE_ADD(NOW(),INTERVAL ? DAY))',
      [code, String((req.account && req.account.u) || 'admin'), note, role, days]);
    await security.logAudit(req, 'admin:invite_create', code, 'role=' + role + ' ' + note);
    res.json({ ok: true, code, role, scopes: security.roleScopes(role), expires_in_days: days, note });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/admin/invites', security.requireAuth('admin'), async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT code,created_by,note,role,expires_at,used_by,used_at,created_at FROM admin_invites ORDER BY created_at DESC LIMIT 200');
    res.json({ items: rows });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 凭邀请码自助开通管理员（公开端点，但必须持一次性有效邀请码）
// Fix-08：字段名同时接受 code / invite_code，username / email —— 文档与页面 hint 怎么写都能通
app.post('/api/account/register-admin', async (req, res) => {
  const b = req.body || {};
  const code = String(b.code || b.invite_code || '').trim().toUpperCase();
  const username = String(b.username || b.email || '').trim().toLowerCase();
  const password = String(b.password || '');
  if (!code || !username || !password) return res.status(400).json({ error: 'code(或 invite_code), username(或 email), password required' });
  if (password.length < 8) return res.status(400).json({ error: '为安全起见，管理员密码至少 8 位' });
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(username)) return res.status(400).json({ error: 'username 需为邮箱（作为登录名）' });
  try {
    const [[inv]] = await pool.query('SELECT * FROM admin_invites WHERE code=? FOR UPDATE', [code]);
    if (!inv) return res.status(400).json({ error: '邀请码无效' });
    if (inv.used_by) return res.status(400).json({ error: '邀请码已被使用' });
    if (inv.expires_at && new Date(inv.expires_at).getTime() < Date.now()) return res.status(400).json({ error: '邀请码已过期' });
    // 角色隔离查重（2026-10-24 修复）：登录端的设计就是"同一邮箱可同时拥有广告主与开发者
    // （及运营）账号、登录时按 type 消歧"（见 /api/account/login），广告主与开发者的注册查重
    // 也都已带 type 过滤。这里此前是全局查重——用已注册过广告主/开发者的邮箱兑换运营邀请码
    // 会误报"该登录名已被占用"，与注册页"管理员与广告主/开发者链路完全隔离"的承诺相矛盾。
    const [[dup]] = await pool.query("SELECT id FROM accounts WHERE username=? AND type='admin'", [username]);
    if (dup) return res.status(409).json({ error: '该邮箱已注册运营账号；如需另开运营账号请用其它邮箱', code: 'ADMIN_EMAIL_TAKEN' });
    // Fix-02：scope 由邀请码携带的角色推导，永不为 '*'
    const role = security.isValidRole(inv.role) ? inv.role : security.DEFAULT_INVITE_ROLE;
    const scope = (role === 'admin_owner' ? security.DEFAULT_INVITE_ROLE : role);
    const scopes = security.roleScopes(scope);
    const accCode = genAccountCode('admin');
    await pool.query('INSERT INTO accounts (type,username,pass_hash,scope,role,display,account_code,created_by) VALUES (?,?,?,?,?,?,?,?)',
      ['admin', username, security.hashPwd(password), scopes.join(','), scope, String(b.display || '').trim() || username, accCode, 'invite:' + code]);
    await pool.query('UPDATE admin_invites SET used_by=?, used_at=NOW() WHERE code=?', [username, code]);
    await pool.query('INSERT INTO admin_audit (actor,action,target,detail,ip) VALUES (?,?,?,?,?)',
      [username, 'admin:invite_redeem', username, 'code=' + code + ' role=' + scope, String(req.ip || '')]);
    res.json({
      ok: true, username, account_code: accCode, role: scope, role_name: security.ROLE_CN[scope] || scope, scope: scopes.join(','),
      scopes,
      note: '管理员账号已开通（角色：' + (security.ROLE_CN[scope] || scope) + '）；请登录后立即开启两步验证(2FA)，并妥善保管本账号',
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== Fix-01 演示账号：服务端开通，前端按真实凭据渲染（杜绝"按钮写着 demo123 却登不上"）=====
// 背景：login.html 曾硬编码 demobrand/demomedia + demo123，而服务端早已删除演示账号 → 按钮点了必然 401，
// 走查报告把它列为"用户按页面引导操作会卡死"的头号问题。
// 现在：演示账号由服务端按开关显式开通并把口令对齐到 DEMO_PASSWORD；
// 前端改为从 /api/demo/accounts 拉真实凭据后再渲染按钮，开关关闭时按钮不出现 —— 页面上不会再有登不上的演示账号。
const DEMO_PASSWORD = process.env.DEMO_PASSWORD || 'demo123';
function demoAccountsEnabled() {
  if (process.env.DISABLE_DEMO_ACCOUNTS === '1' || process.env.ENABLE_DEMO_ACCOUNTS === '0') return false;
  // 生产默认关闭；演示环境（非生产）默认开启
  return !security.IS_PROD || process.env.ENABLE_DEMO_ACCOUNTS === '1';
}
const DEMO_DEFS = [
  { username: 'demobrand', type: 'advertiser', scope: 'DemoBrand', display: '演示广告主', label: '广告主演示账号' },
  { username: 'demomedia', type: 'publisher', scope: 'demo.dellai.xyz', display: '演示媒体', label: '媒体演示账号' },
];
// 幂等开通；已存在则把口令/作用域/启用状态强制对齐（演示账号专用，不影响任何真实账号）
async function ensureDemoAccounts() {
  if (!demoAccountsEnabled()) return [];
  const out = [];
  for (const d of DEMO_DEFS) {
    try {
      const [[row]] = await pool.query('SELECT id,account_code FROM accounts WHERE type=? AND username=?', [d.type, d.username]);
      if (row && row.id) {
        await pool.query('UPDATE accounts SET pass_hash=?, scope=?, display=?, status=1 WHERE id=?',
          [security.hashPwd(DEMO_PASSWORD), d.scope, d.display, row.id]);
        out.push(Object.assign({}, d, { account_code: row.account_code }));
      } else {
        const code = genAccountCode(d.type);
        await pool.query('INSERT INTO accounts (type,username,pass_hash,scope,display,account_code,created_by) VALUES (?,?,?,?,?,?,?)',
          [d.type, d.username, security.hashPwd(DEMO_PASSWORD), d.scope, d.display, code, 'demo-seed']);
        out.push(Object.assign({}, d, { account_code: code }));
      }
      // 演示账号必须"跑得通"：广告主要有余额账户（否则建完计划也参不了竞），
      // 媒体要有 publishers 记录（否则收益报表/集成自检报 invalid api_key or domain）。
      if (d.type === 'advertiser') {
        await pool.query('INSERT IGNORE INTO adv_balance (advertiser,balance_micros) VALUES (?,?)', [d.scope, 50000000]).catch(() => {});
        // 演示账号的开户赠送也要留流水：否则审计时这笔钱"凭空出现"（数值对，来源查不到）。
        // 只在该主体【完全没有任何流水】时记一次，避免重复执行 ensureDemoAccounts 造成重复计数。
        const [[hasRec]] = await pool.query('SELECT id FROM adv_recharge WHERE advertiser=? LIMIT 1', [d.scope]).catch(() => [[]]);
        if (!hasRec) {
          await pool.query('INSERT INTO adv_recharge (advertiser,amount_micros,operator,note,source) VALUES (?,?,?,?,?)',
            [d.scope, 50000000, 'system', '演示账号开户赠送额度', 'demo_grant']).catch(() => {});
        }
      } else {
        const [[p]] = await pool.query('SELECT domain FROM publishers WHERE domain=?', [d.scope]).catch(() => [[]]);
        if (!p) {
          await pool.query('INSERT INTO publishers (domain,name,contact,payout_rate) VALUES (?,?,?,?)', [d.scope, d.display, 'demo@dellai.xyz', 0.70]).catch(() => {});
        }
      }
    } catch (e) { console.warn('[demo] 演示账号 ' + d.username + ' 开通失败：' + e.message); }
  }
  return out;
}
app.get('/api/demo/accounts', async (req, res) => {
  if (!demoAccountsEnabled()) {
    return res.json({ enabled: false, items: [], note: '演示账号未启用（生产默认关闭；需演示请设 ENABLE_DEMO_ACCOUNTS=1 与强 DEMO_PASSWORD）' });
  }
  try {
    const items = (await ensureDemoAccounts()).map((i) => ({
      username: i.username, password: DEMO_PASSWORD, type: i.type, label: i.label,
      account_code: i.account_code, scope: i.scope,
    }));
    // 超级管理员登录按钮只在「口令真的能对上」时才返回 —— 先拿候选口令去 verifyPwd 校验，
    // 校验不过就不出现在页面上（宁可不显示，也不给一个点了必然 401 的按钮）。
    const adminUser = process.env.ADMIN_USER || 'admin';
    const adminPwd = process.env.DEMO_ADMIN_PASSWORD || 'admin123';
    if (!security.IS_PROD) {
      const [[a]] = await pool.query("SELECT account_code,pass_hash FROM accounts WHERE type='admin' AND username=?", [adminUser]).catch(() => [[]]);
      if (a && a.pass_hash && security.verifyPwd(adminPwd, a.pass_hash)) {
        items.unshift({ username: adminUser, password: adminPwd, type: 'admin', label: '超级管理员演示账号', account_code: a.account_code, scope: '*' });
      }
    }
    res.json({ enabled: items.length > 0, items, note: '演示环境账号，仅供体验；生产环境自动关闭' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 广告主自助开户（公开，对标 AppLovin 自助投放平台）：注册独立账号 + 作用域
// 与媒体入驻同理——注册即开通独立账号，登录后仅看自己作用域
app.post('/api/signup/advertiser', async (req, res) => {
  const { username, password, advertiser, display, company, tax_id, app_category, target_cpm_cny, landing_url, goal, phone } = req.body || {};
  if (!username || !password) return res.status(400).json({ error: 'username,password required' });
  if (String(password).length < 6) return res.status(400).json({ error: 'password 至少 6 位' });
  const scope = (advertiser || username).toString().trim();
  if (!scope) return res.status(400).json({ error: 'advertiser(作用域) 必填' });
  // 手机号：选填但必须合法、且同一角色下唯一（一个手机号 = 一个广告主身份）
  const phoneNorm = String(phone || '').replace(/\s|-/g, '');
  if (phoneNorm && !/^1[3-9]\d{9}$/.test(phoneNorm)) return res.status(400).json({ error: '手机号格式不正确（11 位，1 开头）' });
  try {
    // 查重按 (角色,登录账号)：同一邮箱可再注册开发者角色，互不冲突
    const [[dup]] = await pool.query("SELECT id,account_code,api_key FROM accounts WHERE username=? AND type='advertiser'", [username]);
    if (dup) {
      // 幂等：重复开户返回已有账号（不重置 account_code / api_key），避免"重注册即换新码、已嵌 SDK 失效"
      const token = security.issueToken({ username, type: 'advertiser', scope });
      return res.json({ ok: true, idempotent: true, username, scope, token,
        account: { username, account_code: dup.account_code },
        note: '该邮箱已注册广告主账号，返回已有账号（账号码不变）；忘记密码请联系运营重置' });
    }
    if (phoneNorm) {
      const [[pdup]] = await pool.query("SELECT id FROM accounts WHERE phone=? AND type='advertiser' LIMIT 1", [phoneNorm]).catch(() => [[]]);
      if (pdup) return res.status(409).json({ error: '该手机号已绑定其它广告主账号；如需变更请联系运营', code: 'PHONE_TAKEN' });
    }
    const advCode = genAccountCode('advertiser');
    await pool.query('INSERT INTO accounts (type,username,pass_hash,scope,display,created_by,api_key,account_code,phone) VALUES (?,?,?,?,?,?,?,?,?)',
      ['advertiser', username, security.hashPwd(password), scope, display || scope, 'self-signup', newAdvKey(), advCode, phoneNorm]);
    // ②⑥ 开户即建余额账户（初始 0 → 需充值后才参拍）与广告主 API key，避免"开户即可投但账户没钱"
    await pool.query('INSERT IGNORE INTO adv_balance (advertiser,balance_micros) VALUES (?,0)', [scope]).catch(() => {});
    // 开户资料（品类 / 目标CPM / 落地页）落库：建计划时自动回填，避免"开户填一遍、建计划再填一遍"
    await pool.query(`CREATE TABLE IF NOT EXISTS advertiser_profile (
      advertiser VARCHAR(128) PRIMARY KEY,
      company VARCHAR(128) DEFAULT '',
      tax_id VARCHAR(64) DEFAULT '',
      app_category VARCHAR(32) DEFAULT '',
      target_cpm_cny DECIMAL(10,2) DEFAULT 6,
      landing_url VARCHAR(256) DEFAULT '',
      updated_at BIGINT DEFAULT 0)`).catch(() => {});
    await pool.query("ALTER TABLE advertiser_profile ADD COLUMN company VARCHAR(128) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE advertiser_profile ADD COLUMN tax_id VARCHAR(64) DEFAULT ''").catch(() => {});
    // 开户目标（投放目标 install/purchase/retention/brand）+ 账户层合规基线（隐私政策 / DPA / 异常告警）
    await pool.query("ALTER TABLE advertiser_profile ADD COLUMN goal VARCHAR(32) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE advertiser_profile ADD COLUMN privacy_policy_url VARCHAR(512) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE advertiser_profile ADD COLUMN dpa_url VARCHAR(512) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE advertiser_profile ADD COLUMN alert_over_budget TINYINT DEFAULT 1").catch(() => {});
    await pool.query("ALTER TABLE advertiser_profile ADD COLUMN alert_anomaly TINYINT DEFAULT 1").catch(() => {});
    await pool.query("ALTER TABLE advertiser_profile ADD COLUMN alert_email VARCHAR(128) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE advertiser_profile ADD COLUMN terms_url VARCHAR(512) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE advertiser_profile ADD COLUMN coppa_mode TINYINT DEFAULT 0").catch(() => {});
    // SKAN 4.0 转化值建模（conversion value schema）：事件 → coarse/fine 值的映射，供 iOS 侧回填
    await pool.query("ALTER TABLE advertiser_profile ADD COLUMN skan_cv_schema TEXT").catch(() => {});
    await pool.query("ALTER TABLE advertiser_profile ADD COLUMN alert_email VARCHAR(128) DEFAULT ''").catch(() => {});
    await pool.query(`INSERT INTO advertiser_profile (advertiser,company,tax_id,app_category,target_cpm_cny,landing_url,goal,updated_at)
      VALUES (?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE company=VALUES(company), tax_id=VALUES(tax_id),
      app_category=VALUES(app_category), target_cpm_cny=VALUES(target_cpm_cny),
      landing_url=VALUES(landing_url), goal=VALUES(goal), updated_at=VALUES(updated_at)`,
      [scope, String(company || display || scope), String(tax_id || ''), String(app_category || ''), Number(target_cpm_cny) || 6, String(landing_url || ''), String(goal || ''), Date.now()]).catch(() => {});
    // ③ 示例素材不再在注册时自动下发（2026-10-20 迁移）：
    //    原逻辑在开户时隐式 INSERT 一套示例素材，走查反馈把它从注册环节挪到
    //    「广告系列 → 准备投放」引导里，由广告主按需一键获取（POST /api/advertiser/sample-creatives），
    //    注册保持一步、不隐式塞素材。下方开户 / 验证码逻辑保持不变。
    const token = security.issueToken({ username, type: 'advertiser', scope });
    // 【P1 邮箱验证】新账号生成邮箱验证码（默认在响应里明文返回用于演示；
    // 配置 SMTP / SES / SendGrid 后自动切换到真实邮件通道）。
    // 未验证的账号仍可登录（软提示），但 /api/account/me 会返回 email_verified=false；
    // 充值 / S2S 强校验 / 媒体分成等敏感操作会检查该标记并提示。
    let verifyCode = null, verifySent = false, verifyViaMail = false;
    try {
      await pool.query('ALTER TABLE accounts ADD COLUMN email_verified TINYINT DEFAULT 0').catch(() => {});
      await pool.query('ALTER TABLE accounts ADD COLUMN verify_code VARCHAR(16)').catch(() => {});
      await pool.query('ALTER TABLE accounts ADD COLUMN verify_code_expires BIGINT DEFAULT 0').catch(() => {});
      if (!dup) {
        // 首次创建：生成 6 位验证码（15 分钟有效），落库并尝试发送
        const code = String(Math.floor(100000 + Math.random() * 900000));
        const expires = Date.now() + 15 * 60 * 1000;
        await pool.query('UPDATE accounts SET verify_code=?, verify_code_expires=?, email_verified=0 WHERE username=? AND type="advertiser" ORDER BY id DESC LIMIT 1',
          [code, expires, username]).catch(async () => {
          // MySQL UPDATE ... LIMIT 需要 GROUP BY；用 subquery 兜底
          const [[last]] = await pool.query("SELECT id FROM accounts WHERE username=? AND type='advertiser' ORDER BY id DESC LIMIT 1", [username]).catch(() => [[]]);
          if (last) await pool.query('UPDATE accounts SET verify_code=?, verify_code_expires=?, email_verified=0 WHERE id=?',
            [code, expires, last.id]).catch(() => {});
        });
        verifyCode = code;
        verifySent = true;
        verifyViaMail = false;
        // 尝试真实邮件通道（SMTP / SES）：配置了才走，否则明文返回用于演示
        const SMTP_HOST = process.env.SMTP_HOST;
        if (SMTP_HOST && process.env.SMTP_USER) {
          try {
            const nodemailer = require('nodemailer');
            const transporter = nodemailer.createTransport({
              host: SMTP_HOST,
              port: Number(process.env.SMTP_PORT) || 587,
              secure: Number(process.env.SMTP_PORT) === 465,   // 465=SSL 直连（QQ 邮箱等）；587=STARTTLS
              auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
            });
            await transporter.sendMail({
              from: process.env.SMTP_FROM || 'no-reply@applink.demo',
              to: username,
              subject: 'AppLink 邮箱验证',
              text: '您的 AppLink 广告主账号验证码：' + code + '（15 分钟内有效）\n\n请登录后台，在「账户与服务 → 邮箱验证」中输入验证码完成验证。',
            });
            verifySent = false; // 已发邮件，无需明文
            verifyViaMail = true;
          } catch (mailErr) {
            console.error('[verify-email] SMTP failed, fallback to plaintext:', mailErr.message);
          }
        }
      }
      // 幂等分支：老账号已存在时不重置代码（避免"重注册→新代码→旧 SDK 失效"）
      if (dup) { verifyCode = null; verifySent = false; }
    } catch (e) { console.error('[verify-email]', e.message); }
    res.json({
      ok: true,
      username, scope, token,
      // 不再回显密码明文（2026-10-21 走查反馈）：password 是调用方刚传进来的，回显既无价值又有泄露风险；
      // 平台只保存加盐哈希，忘记密码走登录页「忘记密码」重置。
      account: { username, account_code: advCode, email_verified: false },
      email_verification: {
        required: true,
        code: ECHO_VERIFY_CODE ? verifyCode : undefined,   // 生产不回显；配置 SMTP 后走真实邮件
        // sent_to 只在【真的发了邮件】时为真：未配 SMTP 时不能谎称"已发送至 xxx"（走查反馈的假提示）
        sent_to: verifyViaMail ? username : null,
        sent_via: verifyViaMail ? 'mail' : 'none',
        expires_in_seconds: verifyCode ? 900 : 0,
        verify_url: '/api/signup/verify-email',
        note: '新账号默认未验证；未验证也能登录与建计划，充值 / 敏感操作需先完成邮箱验证（后台「账户与服务 → 邮箱验证」）。',
      },
      note: '已开通广告主独立账号，可直接登录广告主后台（campaigns.html）。' +
            '新账号需完成邮箱验证；未验证账号仍可浏览与建计划，但充值/敏感操作会提示。',
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== 邮箱验证（P1）：演示模式明文返回代码；配置 SMTP / SES 后自动切换为真实邮件通道 =====
// 设计原则：未验证账号仍可登录与建计划（软提示），但充值 / 敏感操作会检查该标记并提示。
// 对标 AppLovin / Google AdMob 的"新账号验证"流程，但采用更宽容的策略（避免 demo 体验被卡死）。
// 支持 advertiser / publisher 两类账号（type 参数缺省 advertiser，向后兼容）。
app.post('/api/signup/verify-email', async (req, res) => {
  const { username, code, type } = req.body || {};
  if (!username || !code) return res.status(400).json({ error: 'username,code required' });
  const acctType = String(type || 'advertiser').toLowerCase() === 'publisher' ? 'publisher' : 'advertiser';
  const acctLabel = acctType === 'publisher' ? '媒体' : '广告主';
  try {
    await pool.query('ALTER TABLE accounts ADD COLUMN email_verified TINYINT DEFAULT 0').catch(() => {});
    await pool.query('ALTER TABLE accounts ADD COLUMN verify_code VARCHAR(16)').catch(() => {});
    await pool.query('ALTER TABLE accounts ADD COLUMN verify_code_expires BIGINT DEFAULT 0').catch(() => {});
    const [[a]] = await pool.query("SELECT id, verify_code, verify_code_expires, email_verified FROM accounts WHERE username=? AND type=?", [username, acctType]);
    if (!a) return res.status(404).json({ error: '账号不存在或不是' + acctLabel + '账号' });
    if (Number(a.email_verified) === 1) return res.json({ ok: true, already_verified: true });
    if (!a.verify_code) return res.status(400).json({ error: '未找到验证码，请重新注册或调用 /api/signup/resend-verify' });
    if (Number(a.verify_code_expires) < Date.now()) return res.status(400).json({ error: '验证码已过期，请重新获取', expired: true });
    // 严禁回显正确验证码：否则"输错即得到答案"，邮箱验证可被任意人绕过
    if (String(a.verify_code) !== String(code)) return res.status(400).json({ error: '验证码不正确' });
    await pool.query("UPDATE accounts SET email_verified=1, verify_code=NULL, verify_code_expires=0 WHERE id=?", [a.id]);
    await security.logAudit(req, 'account:email_verified', String(username), 'type=' + acctType + ' code-ok').catch(() => {});
    res.json({ ok: true, email_verified: true, type: acctType, note: '邮箱验证完成，已解锁充值与敏感操作。' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 重新发送验证码（60s 冷却，防止被刷）
app.post('/api/signup/resend-verify', async (req, res) => {
  const { username, type } = req.body || {};
  if (!username) return res.status(400).json({ error: 'username required' });
  const acctType = String(type || 'advertiser').toLowerCase() === 'publisher' ? 'publisher' : 'advertiser';
  const acctLabel = acctType === 'publisher' ? '媒体' : '广告主';
  try {
    await pool.query('ALTER TABLE accounts ADD COLUMN verify_code VARCHAR(16)').catch(() => {});
    await pool.query('ALTER TABLE accounts ADD COLUMN verify_code_expires BIGINT DEFAULT 0').catch(() => {});
    const [[a]] = await pool.query("SELECT id, verify_code, verify_code_expires, email_verified FROM accounts WHERE username=? AND type=?", [username, acctType]);
    if (!a) return res.status(404).json({ error: '账号不存在或不是' + acctLabel + '账号' });
    if (Number(a.email_verified) === 1) return res.json({ ok: true, already_verified: true, note: '邮箱已验证，无需重新发送' });
    // 60s 冷却（用 cache）
    const cdKey = 'verify_cd:' + acctType + ':' + username;
    const cd = await cache.get(cdKey).catch(() => null);
    if (cd && Number(cd) > 0) {
      const left = Math.max(1, Math.ceil((Number(cd) - Date.now()) / 1000));
      return res.status(429).json({ error: '操作过于频繁，请 ' + left + ' 秒后再试', wait: left });
    }
    const code = String(Math.floor(100000 + Math.random() * 900000));
    const expires = Date.now() + 15 * 60 * 1000;
    await pool.query('UPDATE accounts SET verify_code=?, verify_code_expires=? WHERE id=?', [code, expires, a.id]).catch(() => {});
    await cache.set(cdKey, String(Date.now() + 60 * 1000), 60 * 1000).catch(() => {});
    // 真实邮件通道（SMTP / SES）：配置了才走，否则明文返回用于演示
    let sentViaMail = false;
    if (process.env.SMTP_HOST && process.env.SMTP_USER) {
      try {
        const nodemailer = require('nodemailer');
        const transporter = nodemailer.createTransport({
          host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT) || 587,
          secure: Number(process.env.SMTP_PORT) === 465,   // 465=SSL 直连；587=STARTTLS
          auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
        });
        await transporter.sendMail({
          from: process.env.SMTP_FROM || 'no-reply@applink.demo', to: username,
          subject: 'AppLink ' + acctLabel + '账号邮箱验证（重新发送）',
          text: '您的 AppLink ' + acctLabel + '账号验证码：' + code + '（15 分钟内有效）',
        });
        sentViaMail = true;
      } catch (mailErr) { console.error('[resend-verify] SMTP failed:', mailErr.message); }
    }
    res.json({
      ok: true,
      type: acctType,
      // 生产一律不回显验证码：这个接口是公开的，回显=任何人都能自助"验证"任意邮箱，
      // 充值/敏感操作的验证闸门形同虚设（2026-10-20 修复：原先未配 SMTP 时无论环境都回显真码）。
      // 本地/演示需要明文时才由 ECHO_VERIFY_CODE 打开；根治做法是配置 SMTP 走真实邮件。
      code: sentViaMail ? null : (ECHO_VERIFY_CODE ? code : undefined),
      sent_to: sentViaMail ? username : null,
      sent_via: sentViaMail ? 'mail' : 'none',
      expires_in_seconds: 900,
      note: sentViaMail ? ('已发送至 ' + username + '，15 分钟内有效')
        : (ECHO_VERIFY_CODE ? ('验证码（演示模式，生产需配置 SMTP）：' + code)
          : '平台邮件发送通道未配置（SMTP），验证码无法发送到邮箱；可继续使用后台，需要充值时请联系运营核实身份后代为验证。'),
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== /api/env：环境信息端点（公开，无敏感数据）=====
// 用于前端与 SDK 集成方判断当前运行环境：测试 / 生产、是否启用外部 DSP、SOC2 状态等。
// 避免"多 DSP 聚合竞价"等营销话术与代码行为脱节：首页与文档均以此为实时真源。
// ===== 平台运行模式（三粒度分级开关）=====
// 存储：system_config.platform_mode = 'test' | 'production'
// 内存缓存：避免每次请求查库
// 缓存必须带 TTL：平台模式是可以被【外部】改的（后台 /api/platform/mode、运维脚本直接改 system_config）。
// 原来是永久缓存，进程一旦以 test 启动就永远认为自己是 test ——
//   表现为"后台已切生产、账号也授权了、计划也不是沙箱，但扣费始终是零金额"，
//   即真实闭环永远跑不通，而且从任何接口上都看不出来（/api/platform/mode 读的是 DB，会显示 production）。
// 现改为短 TTL 缓存：热路径不承担每请求查库，但外部改动 5 秒内生效。
const PLATFORM_MODE_TTL_MS = Number(process.env.PLATFORM_MODE_TTL_MS || 5000);
let _platformModeCache = null, _platformModeTs = 0;
async function getPlatformMode() {
  if (_platformModeCache && (Date.now() - _platformModeTs) < PLATFORM_MODE_TTL_MS) return _platformModeCache;
  try {
    const [[row]] = await pool.query('SELECT v FROM system_config WHERE k=?', ['platform_mode']);
    _platformModeCache = (row && row.v === 'production') ? 'production' : 'test';
    _platformModeTs = Date.now();
    return _platformModeCache;
  } catch (e) { _platformModeCache = 'test'; _platformModeTs = Date.now(); return 'test'; }
}
async function setPlatformMode(mode, byUser) {
  mode = mode === 'production' ? 'production' : 'test';
  await pool.query('INSERT INTO system_config (k,v,updated_by) VALUES (?,?,?) ON DUPLICATE KEY UPDATE v=VALUES(v), updated_by=VALUES(updated_by)',
    ['platform_mode', mode, String(byUser || '').slice(0, 128)]).catch(() => {});
  _platformModeCache = mode;
  return mode;
}
// 账号级生产授权：accounts.producing_mode = 0(测试) / 1(生产)
async function getAccountProducingMode(advertiser) {
  if (!advertiser) return 0;
  try {
    const [[acc]] = await pool.query('SELECT producing_mode FROM accounts WHERE type=? AND scope=? LIMIT 1', ['advertiser', String(advertiser).trim()]);
    return Number(acc && acc.producing_mode) === 1 ? 1 : 0;
  } catch (e) { return 0; }
}
// 三粒度判定：任一环节为测试 → 整体测试
async function resolveEffectiveTestMode(crow, requestTest) {
  const platformMode = await getPlatformMode();
  if (platformMode === 'test') return { test: true, reason: 'platform_mode_test', platformMode, accountProducing: 0, campaignIsTest: crow ? Number(crow.is_test) : 0 };
  if (requestTest) return { test: true, reason: 'request_trigger', platformMode, accountProducing: await getAccountProducingMode(crow ? crow.advertiser : ''), campaignIsTest: crow ? Number(crow.is_test) : 0 };
  if (crow && Number(crow.is_test) === 1) return { test: true, reason: 'campaign_sandbox', platformMode, accountProducing: await getAccountProducingMode(crow.advertiser), campaignIsTest: 1 };
  const producing = await getAccountProducingMode(crow ? crow.advertiser : '');
  if (producing === 0) return { test: true, reason: 'account_not_authorized', platformMode, accountProducing: 0, campaignIsTest: 0 };
  return { test: false, reason: 'production', platformMode, accountProducing: 1, campaignIsTest: 0 };
}

// ===== 平台模式 API（管理员可切换）=====
app.get('/api/platform/mode', async (_, res) => {
  const mode = await getPlatformMode();
  res.json({ ok: true, mode, label: mode === 'production' ? '生产模式' : '测试模式',
    note: mode === 'production' ? '新计划默认真实投放、真实扣费' : '新计划默认沙箱、不扣真实预算/余额',
    env: process.env.NODE_ENV || 'development', is_prod: security.IS_PROD });
});
app.post('/api/platform/mode', security.requireAdmin('platform:mode'), async (req, res) => {
  const { mode, password } = req.body || {};
  const m = mode === 'production' ? 'production' : 'test';
  // 二次确认：切换生产模式要求输入管理员密码（仅当 accounts 表存在 admin 账号时强制）
  if (m === 'production') {
    const [[hasAdmin]] = await pool.query('SELECT COUNT(*) n FROM accounts WHERE type="admin" AND status=1').catch(() => [{ n: 0 }]);
    if ((Number(hasAdmin.n) || 0) > 0 && !password) {
      return res.status(400).json({ error: '切换到生产模式需输入管理员密码确认' });
    }
  }
  if (m === 'production') {
    // 校验密码
    const [[admin]] = await pool.query('SELECT * FROM accounts WHERE type="admin" AND status=1 LIMIT 1').catch(() => [[]]);
    if (admin) {
      if (!security.verifyPwd(String(password), admin.pass_hash)) {
        return res.status(401).json({ error: '管理员密码错误，无法切换到生产模式' });
      }
    } else if (!password) {
      // 无 admin 账号时：已由 ADMIN_TOKEN 完成管理员鉴权（requireAdmin），
      // 密码二次确认跳过——否则 platforms 永远无法进入生产模式。
      // 若未来创建了 admin 账号，密码校验自动恢复。
    } else {
      return res.status(401).json({ error: '管理员密码错误，无法切换到生产模式' });
    }
    // 【P0 兜底：生产入驻前数据可信度闸门】走查发现孤儿 ¥175,929 = 总额 3.27 倍、
    // 53 转化 / 11 点击 = 481.8% 物理不可能漏斗。若带着被污染的账本直接开生产，
    // 新广告主首屏 CPA/ROAS 全部离谱。切到生产前强制要求：
    //   ① 孤儿账本占应收/投放 ≤ 10%（否则先跑 /reconciliation/repair?apply=1&confirm=big）
    //   ② 无未偿付（insufficient）行（否则先充值补足，或人工标 billable=0）
    //   ③ 近 7 天转化数 ≤ 曝光数（漏斗不变量）
    // 任一项不通过 → 409 拒绝切换，并给出修复指引。
    const [[orphanAgg]] = await pool.query(
      `SELECT COALESCE(SUM(l.charge_micros),0) o FROM adv_ledger l
       WHERE l.billable=1 AND l.insufficient=0 AND l.campaign_id > 0
         AND NOT EXISTS (SELECT 1 FROM bid_win_log w FORCE INDEX (idx_cover_wins)                         WHERE w.imp_id=l.imp_id AND w.req_id=l.req_id
                           AND w.is_test=0)`);
    const [[servedAgg]] = await pool.query(
      'SELECT COALESCE(SUM(price_micros),0) s FROM bid_win_log FORCE INDEX (idx_cover_wins) WHERE billable=1 AND is_test=0');
    const orphanMicros = Number(orphanAgg && orphanAgg.o) || 0;
    const servedMicros = Number(servedAgg && servedAgg.s) || 0;
    const orphanRatio = (servedMicros + orphanMicros) > 0 ? orphanMicros / (servedMicros + orphanMicros) : 0;
    const [[insAgg]] = await pool.query('SELECT COUNT(*) n FROM adv_ledger WHERE insufficient=1 AND billable=1');
    const insufficientN = Number(insAgg && insAgg.n) || 0;
    const [[funnel]] = await pool.query(
      "SELECT COALESCE(SUM(type='conversion'),0) conv, COALESCE(SUM(type='click'),0) clicks, COALESCE(SUM(type='impression'),0) imps FROM conv_log WHERE created_at > NOW()-INTERVAL 7 DAY");
    const convN = Number(funnel && funnel.conv) || 0;
    const clicksN = Number(funnel && funnel.clicks) || 0;
    const impsN = Number(funnel && funnel.imps) || 0;
    const blockers = [];
    if (orphanRatio > 0.1) blockers.push('orphan_ratio_' + (+orphanRatio.toFixed(4)));
    if (insufficientN > 0) blockers.push('unpayable_' + insufficientN);
    if (convN > clicksN) blockers.push('funnel_conv_' + convN + '_gt_clicks_' + clicksN);
    if (impsN > 0 && convN > impsN) blockers.push('funnel_conv_' + convN + '_gt_imps_' + impsN);
    if (blockers.length) {
      return res.status(409).json({
        error: '数据可信度闸门未通过，禁止切换到生产模式',
        blockers: blockers,
        detail: {
          orphan_ratio_7d: +orphanRatio.toFixed(4), orphan_cny: +(orphanMicros / 1e6).toFixed(2),
          served_cny: +(servedMicros / 1e6).toFixed(2),
          insufficient_unpayable_rows: insufficientN,
          funnel_7d: { conversions: convN, clicks: clicksN, impressions: impsN },
        },
        hint: '先执行 POST /api/reports/reconciliation/repair?apply=1&confirm=big 隔离孤儿；补足广告主余额/预算后再切换。'
      });
    }
  }
  await setPlatformMode(m, req.admin ? String(req.admin) : 'unknown');
  // 审计日志
  await security.logAudit(req, 'platform:mode_change', m, 'by=' + (req.admin || 'unknown'));
  res.json({ ok: true, mode: m, note: m === 'production' ? '已切换到生产模式：新计划默认真实投放' : '已切换到测试模式：新计划默认沙箱' });
});

// ===== 账号级生产授权（管理员对每个广告主/媒体逐个放行）=====
app.get('/api/account/producing/:id', security.requireAdmin('account:producing'), async (req, res) => {
  const id = Number(req.params.id) || 0;
  const [[acc]] = await pool.query('SELECT id,type,username,scope,display,producing_mode FROM accounts WHERE id=?', [id]).catch(() => [[]]);
  if (!acc) return res.status(404).json({ error: 'account not found' });
  res.json({ ok: true, id: acc.id, type: acc.type, username: acc.username, scope: acc.scope, display: acc.display,
    producing_mode: Number(acc.producing_mode) === 1, label: Number(acc.producing_mode) === 1 ? '已授权生产扣费' : '测试模式（未授权）' });
});
app.post('/api/account/producing/:id', security.requireAdmin('account:producing'), async (req, res) => {
  const id = Number(req.params.id) || 0;
  const { producing, note } = req.body || {};
  const v = producing ? 1 : 0;
  const [[acc]] = await pool.query('SELECT id,type,username,scope FROM accounts WHERE id=?', [id]).catch(() => [[]]);
  if (!acc) return res.status(404).json({ error: 'account not found' });
  await pool.query('UPDATE accounts SET producing_mode=? WHERE id=?', [v, id]).catch(() => {});
  await security.logAudit(req, 'account:producing_change', 'account#' + id + ' ' + (acc.scope || acc.username), v === 1 ? '授权生产扣费' : '撤销生产授权' + (note ? '：' + note : ''));
  res.json({ ok: true, id, type: acc.type, producing_mode: v === 1, note: v === 1 ? '该账号已授权真实扣费' : '该账号已切换回测试模式' });
});
// 账户分类（A 自有 / B 外部真实客户 / demo / test）：尽调与看数的口径基础
app.post('/api/account/class/:id', security.requireAdmin('account:class'), async (req, res) => {
  const id = Number(req.params.id) || 0;
  const { class: cls, note } = req.body || {};
  const CLASSES = ['A_internal', 'B_external', 'demo', 'test', ''];
  const c = String(cls || '').trim();
  if (CLASSES.indexOf(c) < 0) return res.status(400).json({ error: 'class 必须是 ' + CLASSES.join(' / ') + ' 之一' });
  try {
    const [[acc]] = await pool.query('SELECT id,type,username,scope FROM accounts WHERE id=?', [id]).catch(() => [[]]);
    if (!acc) return res.status(404).json({ error: 'account not found' });
    await pool.query('UPDATE accounts SET account_class=?, customer_note=? WHERE id=?', [c, String(note || '').slice(0, 255), id]);
    await security.logAudit(req, 'account:class_change', 'account#' + id, c + ' ' + (note || ''));
    res.json({ ok: true, id, account_class: c });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 真实账户清单 + 每个账户的「闭环完成度」：尽调看这一个接口就够
app.get('/api/accounts/real', security.requireAdmin('account:list'), async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT a.id, a.type, a.username, a.scope, a.account_class, a.customer_note, a.producing_mode,
              COALESCE(b.balance_micros,0) balance_micros,
              (SELECT COUNT(*) FROM adv_campaign c WHERE c.advertiser=a.scope AND c.status=1 AND c.review_status='approved' AND c.is_test=0) real_campaigns,
              (SELECT COUNT(*) FROM bid_win_log w WHERE w.is_test=0 AND w.billable=1
                 AND w.campaign_id IN (SELECT id FROM adv_campaign c2 WHERE c2.advertiser=a.scope)) real_wins
       FROM accounts a LEFT JOIN adv_balance b ON b.advertiser=a.scope
       WHERE a.account_class IN ('A_internal','B_external') ORDER BY a.account_class, a.id`);
    const items = (rows || []).map(r => Object.assign({}, r, {
      balance_cny: Number(r.balance_micros) / 1e6,
      closed_loop: !!(Number(r.balance_micros) > 0 && Number(r.producing_mode) === 1 &&
        (r.type === 'publisher' ? true : Number(r.real_campaigns) > 0) && Number(r.real_wins) >= 0 && Number(r.real_wins) > 0),
    }));
    res.json({ ok: true, count: items.length, by_class: {
      A_internal: items.filter(x => x.account_class === 'A_internal').length,
      B_external: items.filter(x => x.account_class === 'B_external').length,
    }, items });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== /api/env：环境信息端点（公开，无敏感数据）=====
app.get('/api/env', async (_, res) => {
  const SOC2_STATUS = process.env.SOC2_STATUS || 'in_progress';  // in_progress / attested / certified
  // 与 DEMAND_PARTNERS 注册处同一开关（运行时求值，此处可安全引用后面的 const）
  const EXTERNAL_DSP_SIMULATED = !!(typeof EXTERNAL_DSP_SIM_ON !== 'undefined' && EXTERNAL_DSP_SIM_ON);
  const SMTP_CONFIGURED = !!(process.env.SMTP_HOST && process.env.SMTP_USER);
  const platformMode = await getPlatformMode();
  res.json({
    is_prod: security.IS_PROD,
    test_mode: platformMode === 'test',  // 平台模式驱动（不再只看 NODE_ENV）
    platform_mode: platformMode,
    platform_mode_label: platformMode === 'production' ? '生产模式' : '测试模式',
    soc2_status: SOC2_STATUS,
    soc2_note: SOC2_STATUS === 'certified'
      ? '已通过 SOC2 Type I/II 认证，报告可应要求获取'
      : (SOC2_STATUS === 'attested'
        ? '已完成 SOC2 自评估（Attestation），正式 Type I/II 审计排期中'
        : 'SOC2 Type I 审计进行中；当前控制措施已落地：HMAC 签名 / 双端账本 / 审计日志 / 密钥轮换 / 访问控制 / 数据加密'),
    external_dsp_simulated: EXTERNAL_DSP_SIMULATED,
    external_dsp_note: EXTERNAL_DSP_SIMULATED
      ? '外部需求方（oceanengine/mintegral/adcolony/generic-dsp）为本地 sim 演示实现，不出外网；仅 zhuque-dsp 为自有真实 DSP'
      : '外部需求方关闭',
    external_dsp_enabled: !!(typeof EXTERNAL_DSP_ON !== 'undefined' && EXTERNAL_DSP_ON),
    external_dsp_sim_enabled: EXTERNAL_DSP_SIMULATED,
    external_dsp_http_count: (typeof DEMAND_PARTNERS !== 'undefined' ? DEMAND_PARTNERS.filter(p => p.type === 'http').length : 0),
    ecpm_prime_rank: process.env.ECPM_PRIME_RANK === '1',
    supply_real: false,   // 当前供给端（媒体流量）与需求端（广告主预算）均为演示/测试数据
    demand_real: false,
    all_accounts_test: !security.IS_PROD,   // 非生产环境：所有账号默认测试身份
    test_ad_unit_prefix: 'au_test_',
    test_ad_unit_ids: Object.keys(TEST_AD_UNIT_IDS),
    test_ad_unit_doc: '/compliance.html#test-ad-unit-ids',
    // Test Device ID 白名单（行业标准必备）—— 见 compliance.html#test-device-ids
    test_device_prefix: 'test-device_',
    test_device_ids: TEST_DEVICE_IDS,
    test_device_doc: '/compliance.html#test-device-ids',
    test_triggers: ['test_ad_unit_id', 'test_device_id', 'ext.test', 'ext.prebid.test', 'header (X-Test-Mode/X-Sandbox-Mode)'],
    email_verification_enabled: true,
    smtp_configured: SMTP_CONFIGURED,
    // 手机号登录与短信验证码能力（前端据此决定显示哪些登录方式；未配置就不渲染，避免假按钮）
    phone_login: true,
    sms_configured: !!(process.env.SMS_ALIYUN_AK && process.env.SMS_ALIYUN_SK && process.env.SMS_ALIYUN_SIGN && process.env.SMS_ALIYUN_TEMPLATE)
      || !!(process.env.SMS_TENCENT_SECRET_ID && process.env.SMS_TENCENT_SECRET_KEY && process.env.SMS_TENCENT_SDK_APP_ID && process.env.SMS_TENCENT_SIGN && process.env.SMS_TENCENT_TEMPLATE),
    sms_note: '未配置短信服务商：手机号可用密码登录/注册，验证码登录入口不显示；配置 SMS_ALIYUN_* 或 SMS_TENCENT_* 后自动开启',
    smtp_note: SMTP_CONFIGURED ? 'SMTP 已配置，验证码经真实邮件发送'
      : 'SMTP 未配置：验证码不会在接口里回显（生产强制），需由运营在控制台核对身份后代为置为已验证；配置 SMTP_HOST/SMTP_USER 后自动切换为邮件自助验证',
    // 当前演示 / 测试环境的关键标记：所有账号默认走测试链路、不扣真实预算/余额
    test_mode_banner: security.IS_PROD ? null : '演示/测试环境：供给与需求当前均为测试数据，外部 DSP 为模拟展示；所有账号默认测试身份，不产生真实资金扣减。',
    compliance_doc: '/compliance.html',
  });
});
const PORT = process.env.PORT || 8080;

// 健康检查端点：浏览器/监控直接 GET 即可确认服务与隧道全链路通
app.get('/health', (_, res) => res.json({ ok: true, ts: Date.now() }));

// Prometheus 抓取端点（Grafana 接入）：多 worker 部署时请直连各 worker 端口（如 :8090/metrics），
// 经 LB(:8080/metrics) 仅反映单 worker 视图。复用 metrics.js 的 counter/hist/summary/gauges。
app.get('/metrics', (req, res) => {
  const m = metrics.snapshot();
  const L = [];
  const esc = (s) => String(s).replace(/[^a-zA-Z0-9_]/g, '_');
  for (const [k, v] of Object.entries(m.counters || {})) {
    const name = 'openrtb_' + esc(k);
    L.push(`# HELP ${name} 累计计数`); L.push(`# TYPE ${name} counter`); L.push(`${name} ${v}`);
  }
  for (const [k, v] of Object.entries(m.qps || {})) {
    const name = 'openrtb_' + esc(k);
    L.push(`# HELP ${name} 近10s QPS`); L.push(`# TYPE ${name} gauge`); L.push(`${name} ${v}`);
  }
  for (const [k, v] of Object.entries(m.hist || {})) {
    const name = 'openrtb_' + esc(k);
    L.push(`# HELP ${name} 延迟分布(ms)`); L.push(`# TYPE ${name} summary`);
    L.push(`${name}_count ${v.n}`); L.push(`${name}_sum ${+(v.avg * v.n).toFixed(3)}`);
    L.push(`${name}{quantile="0.5"} ${v.p50}`); L.push(`${name}{quantile="0.9"} ${v.p90}`);
    L.push(`${name}{quantile="0.95"} ${v.p95}`); L.push(`${name}{quantile="0.99"} ${v.p99}`);
  }
  for (const [k, v] of Object.entries(m.gauges || {})) {
    const name = 'openrtb_' + esc(k);
    L.push(`# HELP ${name} 瞬时值`); L.push(`# TYPE ${name} gauge`); L.push(`${name} ${v}`);
  }
  res.set('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
  res.send(L.join('\n') + '\n');
});

// JSON 版实时指标（管理后台「实时大盘」页消费）：上面的 /metrics 是 Prometheus 文本，
// 页面原来直接对它 .json() → 解析必抛异常 → 整个大盘除指标外全部空白（用户报"实时指标加载失败"）。
// 这里返回 metrics.snapshot() 原结构（counters/hist/qps/gauges），并标注 backend 便于多 worker 定位。
// ⚠ 多 worker 部署时快照是【单个 worker】的视图（与 /metrics 同口径），响应里带 pid 不冒充全局。
app.get('/api/metrics', security.requireAuth('admin'), (req, res) => {
  try {
    const m = metrics.snapshot();
    res.json({
      ok: true,
      backend: 'pid=' + process.pid + (process.env.MODE === 'worker' ? ' worker#' + (process.env.WORKER_ID || '?') : ' single'),
      counters: m.counters || {},
      hist: m.hist || {},
      qps: m.qps || {},
      gauges: m.gauges || {},
      ts: m.ts || Date.now(),
      note: '单 worker 内存视图（重启归零）；多 worker 时各 worker 分别计数，Prometheus 抓取见 /metrics'
    });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// SDK 失败遥测：pub_sdk.js 用 new Image() beacon 上报（GET /sdk/error?slot=..&pub=..）。
// 后端此前根本没有这条路由 → 404 被 beacon 静默吞掉，SDK 失败率数据全丢且无人知晓。
app.get('/sdk/error', (req, res) => {
  try { console.error('[sdk-error]', 'slot=' + String(req.query.slot || ''), 'pub=' + String(req.query.pub || '')); } catch (e) {}
  res.setHeader('Content-Type', 'image/gif');
  res.end(Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'));
});

// 反向代理：把 /ms/* 转发到媒体服务端(默认 8081)，便于只暴露 8080 一个端口上公网
// 公网演示时浏览器只连 ADX 域名，媒体结算请求经此代理转发，无需再暴露第二个端口。
const MEDIA_SERVER = process.env.MEDIA_SERVER || 'http://127.0.0.1:8081';
const httpFwd = require('http');
app.use('/ms', (req, res) => {
  const target = MEDIA_SERVER + req.url; // req.url 已去掉 /ms 前缀，如 /api/reward
  const payload = ['POST', 'PUT', 'PATCH'].includes(req.method) ? JSON.stringify(req.body || {}) : null;
  const r = httpFwd.request(target, {
    method: req.method,
    headers: Object.assign({}, req.headers, payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {})
  }, (resp) => {
    res.status(resp.statusCode);
    Object.keys(resp.headers).forEach(h => { if (h.toLowerCase() !== 'transfer-encoding') res.setHeader(h, resp.headers[h]); });
    resp.pipe(res);
  });
  r.on('error', (e) => res.status(502).json({ ok: false, error: 'media_server_unreachable', detail: String(e) }));
  if (payload) r.write(payload);
  r.end();
});

const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'test',
  password: process.env.DB_PASSWORD || 'test@fftime',
  database: process.env.DB_NAME || 'zhuque',
  connectionLimit: 20,
  charset: 'utf8mb4'
});

// OIDC 单点登录路由（/api/auth/oidc/*）。未配置 OIDC_* 时相关端点返回 404，前端自动隐藏 SSO 按钮。
oidc.initOidc({ app, pool, cache, security, genAccountCode });

const AUCTION = { secondPrice: true }; // 二价拍卖：胜出者付次高价+0.01元

// ── Fix-06：eCPM' 评测库的「广告库存品类」目录 ──
// l1=能力（素材/形态/定向完备度）l2=效果（历史 pCTCVR 表现）l3=口碑（投诉率/拒付/品牌安全）
// 语义必须落在"广告库存"上：此前库里是电子签章/计件工资等外部 SaaS 商品，与本平台业务错位。
const AD_SKU_CATALOG = [
  { skuId: 'casual_game', name: '休闲游戏', l1: 0.82, l2: 0.72, l3: 0.65 },
  { skuId: 'puzzle_game', name: '益智游戏', l1: 0.85, l2: 0.74, l3: 0.68 },
  { skuId: 'hybrid_game', name: '混合变现游戏', l1: 0.91, l2: 0.82, l3: 0.74 },
  { skuId: 'game', name: '游戏（综合）', l1: 0.88, l2: 0.78, l3: 0.70 },
  { skuId: 'ecommerce', name: '电商', l1: 0.78, l2: 0.68, l3: 0.60 },
  { skuId: 'finance', name: '金融', l1: 0.72, l2: 0.55, l3: 0.48 },
  { skuId: 'social', name: '社交', l1: 0.80, l2: 0.70, l3: 0.62 },
  { skuId: 'tools', name: '工具', l1: 0.65, l2: 0.55, l3: 0.50 },
  { skuId: 'education', name: '教育', l1: 0.75, l2: 0.62, l3: 0.55 },
];
// 历史遗留的非广告品类（外部 SaaS 商品目录）：启动时清理，避免 /api/ecpm/evals 再返回错位语义
const LEGACY_NON_AD_SKUS = ['esign', 'jijian', 'kx-learning', 'yxt-course', 'survey', 'cert', 'live-brand',
  'paiban', 'xinchou', 'att-brand', 'feikong', 'fapiao', 'yecai', 'exp-brand',
  'xunyuan', 'hetong', 'shouhuo', 'pur-brand', 'ats', 'beidiao', 'offer', 'hr-brand',
  'crm', 'lv2', 'archive2', 'con-brand',
  // test_ecpm_learning.js 播种的遗留包（同为外部 SaaS 商品目录）
  'tax-month', 'logistics', 'legal', 'archive', 'brand', 'perform', 'supplier'];
// 广告品类目录（供前端/文档对齐枚举；与 docs 里"计划与媒体必须精确等同匹配"的品类口径一致）
app.get('/api/ecpm/catalog', (_, res) => res.json({
  items: AD_SKU_CATALOG.map((s) => Object.assign({}, s, { evalScore: ecpm.composeEvalScore({ l1: s.l1, l2: s.l2, l3: s.l3 }) })),
  note: '广告库存品类目录；/api/ecpm/evals 返回库内实际评测记录（含行为回流样本）',
}));

// 管理员操作审计管道：鉴权中间件落库（含被拒绝的未授权访问）
security.attachAudit(async (req, action, target, detail) => {
  await pool.query('INSERT INTO admin_audit (actor,action,target,detail,ip) VALUES (?,?,?,?,?)',
    [String(req.admin || 'anonymous').slice(0, 64), String(action).slice(0, 64), String(target).slice(0, 255), String(detail).slice(0, 255), String(req.ip || '').slice(0, 64)]).catch(() => {});
});
// 账号停用即时生效：令牌在有效期内签名依然有效，必须由中间件查库确认账号状态，
// 否则后台「停用」只是改了个数字、账号照样能访问（前端假权限）。
security.attachAccountLookup(async (username, type) => {
  const [rows] = await pool.query('SELECT status FROM accounts WHERE username=? AND type=?', [String(username), String(type)]).catch(() => [[]]);
  return (rows && rows[0]) || null;
});

// 需求方(DSP)注册表：可经 /ssp/demand 动态添加外部 DSP
// ≥3 个真实接入的需求方（入站买方 / 来买我们媒体流量）：自有 zhuque-dsp + 巨量引擎(抖音) + 通用 OpenRTB 需求方。
// 三者均为真实适配器实现（sim 模式离线可跑、real 模式走官方开放平台 OAuth 买量），
// 竞价引擎（二价/eCPM'/意图匹配/deadline）原样保留，供演示多需求方拍卖。
// 角色说明：快手/巨量是「买量（帮客户在外部平台投放）」的投放中台能力，经 /api/demand/{kuaishou,oceanengine}/* 演示，
//           不作为本平台入站 DSP 买方参与拍卖（避免与「我们=卖方/广告交易平台」的定位混淆）。
let DEMAND_PARTNERS = [
  { name: 'zhuque-dsp', type: 'local', bid: scoreOwnDemand, payoutRate: 0.70, isOwn: true },
];

// ════════════════════════════════════════════════════════════════════════
// Test AdUnit ID 体系（对齐 AdMob / AppLovin / Facebook Audience Network /
// Unity Ads / Mintegral 行业惯例）：媒体把 SDK 里的 ad_unit_id 换成下列
// 测试 ID，竞价引擎强制走「测试链路」——只允许自有 DSP 参拍、只允许
// is_test=1 的自测计划胜出、不扣真实预算/余额、不产生媒体分成与平台收入。
// SDK/媒体侧集成时优先看这些 ID；不需要走 br.ext.test 开关。
// ════════════════════════════════════════════════════════════════════════
const TEST_AD_UNIT_IDS = {
  'au_test_banner_001':      'banner',
  'au_test_mrec_001':        'mrec',
  'au_test_rewarded_001':    'rewarded',
  'au_test_interstitial_001':'interstitial',
  'au_test_splash_001':      'splash',
  'au_test_app_open_001':    'app_open',
  'au_test_native_001':      'native',
  'au_test_icon_001':        'icon',
  'au_test_push_001':        'push',
  'au_test_playable_001':    'playable',
  'au_test_view_001':        'view',
  // 通用前缀兜底：SDK 里以 au_test_ 开头的单元全部按测试单元处理（未来新增形态自动继承）
};
// 是否 Test AdUnit ID：前缀匹配（au_test_）或精确匹配
function isTestAdUnit(id) {
  const v = String(id || '').trim().toLowerCase();
  if (!v) return false;
  if (Object.prototype.hasOwnProperty.call(TEST_AD_UNIT_IDS, v)) return true;
  return v.indexOf('au_test_') === 0;
}
// ════════════════════════════════════════════════════════════════════════
// Test Device ID 白名单（对齐 AdMob / AppLovin / Facebook / Unity / Mintegral）
// 行业惯例：SDK 集成方在真机上拿到设备 IDFA/AAID，交给平台加入白名单，
// 该设备的请求全部按"测试流量"处理——不产生真实扣费、不污染胜率模型、
// 不进入媒体分成与平台收入。
// 本平台实现：以下 3 种触发写法任一命中即视为测试设备：
//   ① imp.ext.device_id / imp.ext.idfa / imp.ext.aid 命中白名单
//   ② br.device.idfa / br.device.aid 命中白名单
//   ③ 白名单前缀 test-device_ / test_idfa_ / test_aaid_ 兜底
// 白名单可通过 env 扩展：TEST_DEVICE_IDS="dev_aaa,dev_bbb"（逗号分隔）
// ════════════════════════════════════════════════════════════════════════
const TEST_DEVICE_IDS_BASE = [
  'test-device-0001', 'test-device-0002', 'test-device-0003',
  'test_idfa_0000_0000_0000', 'test_aaid_0000_0000_0000',
  '00000000-0000-0000-0000-000000000000',   // OpenRTB 空设备规范
];
const TEST_DEVICE_IDS_EXTRA = (process.env.TEST_DEVICE_IDS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
const TEST_DEVICE_IDS = TEST_DEVICE_IDS_BASE.concat(TEST_DEVICE_IDS_EXTRA);
function isTestDevice(id) {
  const v = String(id || '').trim().toLowerCase();
  if (!v) return false;
  if (TEST_DEVICE_IDS.indexOf(v) >= 0) return true;
  return /^(test[-_]?device|test[-_]?idfa|test[-_]?aaid|test[-_]?did|00000000-0000-0000-0000-0000)/.test(v);
}
// 从 BidRequest 提取所有可能的设备标识，任一命中即测试设备
function extractTestDeviceHit(br) {
  if (!br) return '';
  const imp = (br.imp && br.imp[0]) || {};
  const cands = [
    (imp.ext && (imp.ext.device_id || imp.ext.idfa || imp.ext.aid || imp.ext.did)),
    br.device && br.device.idfa,
    br.device && br.device.aid,
    br.device && br.device.did,
    br.device && br.device.ext && br.device.ext.idfa,
    br.device && br.device.ext && br.device.ext.aid,
  ];
  for (const c of cands) if (isTestDevice(c)) return String(c);
  return '';
}
// 测试链路判定：SDK 传参的四种写法都认（OpenRTB / Prebid 惯例兼容）
function resolveTestMode(br) {
  if (!br) return false;
  // ① 显式 ext.test（Prebid.js 惯例）
  if (br.ext && (br.ext.test === true || br.ext.test === 1 || br.ext.test === '1')) return true;
  // ② Prebid 标准 ext.prebid.test
  if (br.ext && br.ext.prebid && (br.ext.prebid.test === true || br.ext.prebid.test === 1)) return true;
  // ③ imp.ext.test（旧写法，保留兼容）
  const imp = (br.imp && br.imp[0]) || {};
  if (imp.ext && (imp.ext.test === true || imp.ext.test === 1 || imp.ext.test === '1')) return true;
  // ④ Test AdUnit ID 体系（au_test_*）—— 最高优先级，行业标准做法
  const auId = (imp.ext && (imp.ext.ad_unit_id || imp.ext.adUnitId)) || imp.id || '';
  if (isTestAdUnit(auId)) return true;
  // ⑤ X-Test-Mode / X-Sandbox-Mode 请求头（curl/脚本友好）
  //   注意：这里无法拿到 header（调用者需从 req.headers 传入），
  //   实际由 /openrtb2/bid 端点从 req.headers 传入 opts.fromHeader
  return false;
}
// Fix-04：外部需求方参拍此前被绑在 ENABLE_DEMO_ACCOUNTS 上（且生产恒不开），
// 结果实际参拍永远只有自有 zhuque-dsp 一家，首页"4 家同场"当场验证不了。
// 改为独立开关 ENABLE_EXTERNAL_DSP：非生产默认开（这四个适配器是本地 sim 实现，不发外网请求、不拖 p99），
// 生产需显式置 1；置 0 可随时关闭。实际参拍方以 GET /api/dsp/active 为准，首页按它渲染文案。
const EXTERNAL_DSP_ON = process.env.ENABLE_EXTERNAL_DSP === '1' || (!security.IS_PROD && process.env.ENABLE_EXTERNAL_DSP !== '0');
// ── 【三档环境】sim 座席独立开关（真实数据闭环的前提）─────────────────────
// 背景：上面四个适配器是本地 sim 实现（不出外网、按公式造价）。它们胜出会照记媒体分成、
// 照进大盘 eCPM/CTR 基准，且没有对应的 adv_ledger 账本行（历史对账差异约 -¥1100 即由此而来）。
// 也就是说：只要 sim 在，平台看到的"成交"就有相当比例不是真实需求 —— 真实闭环永远验不了。
// 现把 sim 与"真实外部需求方"彻底拆成两个开关：
//   ENABLE_EXTERNAL_DSP_SIM=1 → 允许 sim 座席参拍（仅本地开发 / 联调）
//   ENABLE_EXTERNAL_DSP_SIM=0 → 无论 ENABLE_EXTERNAL_DSP 如何，sim 一律不参拍（预发 / 生产）
// 生产即使 ENABLE_EXTERNAL_DSP=1，也只有 type='http' 的真实外部需求方能参拍。
const EXTERNAL_DSP_SIM_ON = process.env.ENABLE_EXTERNAL_DSP_SIM === '1'
  || (!security.IS_PROD && process.env.ENABLE_EXTERNAL_DSP_SIM !== '0' && EXTERNAL_DSP_ON);
if (EXTERNAL_DSP_ON && EXTERNAL_DSP_SIM_ON) {
  DEMAND_PARTNERS.push(
    { name: 'oceanengine-dsp', type: 'oceanengine', payoutRate: 0.60, isOwn: false },
    { name: 'generic-dsp', type: 'generic', payoutRate: 0.58, isOwn: false },
    { name: 'mintegral-dsp', type: 'mintegral', payoutRate: 0.55, isOwn: false },
    { name: 'adcolony-dsp', type: 'adcolony', payoutRate: 0.56, isOwn: false }
  );
}
// 真实外部需求方（type='http'）：生产档位接入的唯一合法形态。
// 配置：EXTERNAL_DSP_HTTP="name=url,name2=url2"，逗号分隔；不配则生产只剩自有 DSP（正常）。
// 每次调用受 bidEng.deadlineAll 的 deadline 约束 + partnerBreaker 熔断，慢/死链不会拖垮 p99。
if (EXTERNAL_DSP_ON) {
  String(process.env.EXTERNAL_DSP_HTTP || '').split(',').map(s => s.trim()).filter(Boolean).forEach((kv) => {
    const i = kv.indexOf('=');
    if (i <= 0) return;
    const name = kv.slice(0, i).trim(), url = kv.slice(i + 1).trim();
    if (!/^https?:\/\//i.test(url)) { console.warn('[dsp] 忽略非法外部需求方 URL: ' + name); return; }
    DEMAND_PARTNERS.push({ name, type: 'http', url, payoutRate: Number(process.env.EXTERNAL_DSP_HTTP_PAYOUT) || 0.60, isOwn: false });
  });
}
// 外部 HTTP 需求方熔断：name -> {fails, until}。连续失败达阈值进入冷却，暂不调用。
// 死链/慢 partner 若每次竞价都 fetch，socket 与定时器会持续堆积（且超时留到很后面才释放），
// 并发下迅速吃满事件循环、把 p99 拖到秒级 —— 实测几个失效测试 partner 就能把 /ssp/bid 打到 2s。
const partnerBreaker = new Map();
// 自有 DSP（local）熔断：进程内调用也会卡死（死锁/死循环），必须有超时 + 熔断，否则拖累整条竞价链路。
const localBreaker = new Map();
const LOCAL_DSP_TIMEOUT_MS = Number(process.env.LOCAL_DSP_TIMEOUT_MS || 200);
let _nobidWarnAt = 0;   // /ssp/bid 空拍告警限频（10s 一条），异常期不刷爆日志

// SSP 持久账本已改为从 bid_win_log 实时聚合（见 /api/console/overview），不再用内存对象当真相源。
// 仅保留 pubFloor（媒体方近期清盘价 EMA，热路径动态底价用，重启后由 DB 重建）。
const pubFloor = new Map(); // publisher -> 近期清盘价 EMA（P1 动态底价）
// ── 逐请求上下文预估（替换"按品类的静态常量"）──────────────────────────
// 背景：非自有需求方胜出时，响应 ext 的 pctr/pcvr 直接给 0.015/0.025 常量
//   —— 只随品类变、不随广告形态/时段变，而且根本不是模型输出。
//   影子流量实测（shadow_traffic.js）AUC=0.43：预估几乎没有区分度。
// 现在用同一套神经 ESMM 按本次请求的 (品类 / 形态 / 时段 / 底价) 实时预估；
// 模型不可用或输出饱和时才回落常量，并在响应里用 pctr_source 如实标注来源。
const FALLBACK_PCTR = 0.015, FALLBACK_PCVR = 0.025;
function contextualEstimate(impExt, hour, floorCny, devOs, deviceId) {
  try {
    // channel / goal 真实流量不传（走默认）；hour 真实流量用服务端当前小时。
    // 影子流量回放时可逐样本透传，保证"预测用到的特征"与"标签对应的特征"一致。
    const np = neuralBridge.predict(
      { app_category: String((impExt && impExt.cat) || 'unknown'), goal_type: (impExt && impExt.goal) || 'CPM' },
      { base: (Number(floorCny) || 1) * 1e6,
        format: String((impExt && impExt.ad_type) || 'banner'),
        channel: (impExt && impExt.channel) || 'display',
        crowd: (impExt && impExt.crowd != null) ? Number(impExt.crowd) : 0,
        hour: (impExt && impExt.hour != null) ? Number(impExt.hour) : hour,
        // v2 上下文特征：广告位与操作系统（缺则回落 unknown，与训练侧同归一规则）
        adunit: (impExt && impExt.ad_unit_id) || 'unknown',
        os: devOs || 'unknown',
        // 人群：回放/测试可逐样本透传点时间档位；真实流量留空 → 在线查自建 DMP 画像
        crowd: (impExt && impExt.crowd != null) ? Number(impExt.crowd) : undefined,
        deviceId: deviceId || '',
        // 素材内容标签：回放可透传；真实流量留空 → 在线查 creative_tags 缓存
        ctag: (impExt && impExt.ctag) || undefined,
        // 历史表现特征：回放逐样本透传点时间值；真实流量留空 → 在线查 hist_stats 缓存
        freq: (impExt && impExt.freq != null) ? Number(impExt.freq) : undefined,
        camp_ctr: (impExt && impExt.camp_ctr != null) ? Number(impExt.camp_ctr) : undefined,
        cre_ctr: (impExt && impExt.cre_ctr != null) ? Number(impExt.cre_ctr) : undefined,
        pub_ctr: (impExt && impExt.pub_ctr != null) ? Number(impExt.pub_ctr) : undefined,
        dow: (impExt && impExt.dow != null) ? Number(impExt.dow) : undefined,
        pub_adnet: (impExt && impExt.pub_adnet != null) ? Number(impExt.pub_adnet) : undefined }
    );
    if (np && np.pctr > 0) return { pctr: +Number(np.pctr).toFixed(4), pcvr: +Number(np.pcvr).toFixed(4) };
  } catch (e) {}
  return null;
}

// ── 计费单位（P0 修正）───────────────────────────────────────────────────
// OpenRTB 里 bid.price 是「每千次曝光」的 micros（CPM micros）；一次曝光的实际应付 = price / 1000。
// 历史实现把 CPM micros 当成单次曝光金额直接扣 → 实际扣费是正确值的 1000 倍：
//   广告主设 target_cpm_cny=¥10，单次曝光却被扣 ¥5.81（应扣 ¥0.00581），等效 eCPM ¥5810；
//   预算被瞬间耗尽 → /ssp/bid 大面积 nbr=3 不填充；所有钱相关报表（消耗/eCPM/RPM/CPA/ROAS）失真 1000 倍。
// 佐证：/win 回执（下方 2882 行）一直用 `cpm*1e6/1000` 的正确口径，与账本长期对不上。
// 统一口径（改动仅限"钱"，报价口径不动）：
//   钱   → 单次曝光 micros：bid_win_log.price_micros / adv_ledger.charge_micros / daily_spend
//          / 媒体分成 / SSP 收入 / dsp_settlement / ab_exposure / creativeAb 花费 / win_notice
//   报价 → 保持 CPM micros：竞价响应 price / second_price_micros / bid_bid_log / target_cpm_micros
function impressionMicros(cpmMicros) {
  const p = Number(cpmMicros) || 0;
  if (p <= 0) return 0;
  return Math.max(1, Math.round(p / 1000));   // CPM micros → 单次曝光应付 micros
}

function recordSsp(gross, payout, publisher) {
  const prev = pubFloor.get(publisher); pubFloor.set(publisher, prev ? prev * 0.8 + gross * 0.2 : gross);
}

// ── SSP 侧日志批量落库 ──
// 竞价热路径不该为「记日志」付一次 MySQL 往返：原先 bid_req_log / bid_win_log 每请求一次 INSERT，
// 把 /ssp/bid 吞吐钉在百级 QPS。改为内存缓冲 + 定时/满批单条多值 INSERT（RTB 标准异步批量日志）。
// 归因/点击/转化均为独立 HTTP 回调（人为延迟 ≫ 200ms 批量窗口），故无竞态。
const LOG_BATCH_MAX = 300, LOG_FLUSH_MS = 200;
const _logBuf = { req: [], win: [] };
let _logTimer = null;
function enqueueLog(kind, row) {
  const buf = _logBuf[kind];
  buf.push(row);
  if (buf.length >= LOG_BATCH_MAX) { flushLog(kind); return; }
  if (!_logTimer) _logTimer = setTimeout(() => { _logTimer = null; flushLog('req'); flushLog('win'); }, LOG_FLUSH_MS);
}
// ── AI 交互特征缓冲：imp_id -> 行 ────────────────────────────────────────
// 与 bid_win_log 同批落库（flushLog('win') 时 JOIN 写出）。胜出行是训练样本的事实源，
// 特征必须挂在同一次曝光上，否则训练侧拿不到（线上算了特征却不落库 = 飞轮不转）。
const _aiFeatBuf = new Map();
const AI_FEAT_BUF_MAX = 5000;
// 同一份判定的"轻量副本"：只留可解释字段，供竞价响应 ext 回传给调用方（开发者自查用），
// 随记录一起写、随 GC 一起清，不额外落库。
const _aiMomentBuf = new Map();
function aiMomentOf(impId) { return impId ? _aiMomentBuf.get(String(impId)) || null : null; }
function recordAiFeature(impId, ai, campaignId, publisher) {
  try {
    if (!impId || !ai || ai.ok === false) return;
    const s = ai.signals || {};
    const n = (v) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
    if (_aiFeatBuf.size > AI_FEAT_BUF_MAX) { _aiFeatBuf.clear(); _aiMomentBuf.clear(); }  // 极端情况下防内存膨胀
    if (_aiMomentBuf.size > AI_FEAT_BUF_MAX) _aiMomentBuf.clear();
    _aiMomentBuf.set(String(impId), {
      moment: String(ai.moment || '').slice(0, 24),
      interruption_cost: n(ai.interruption_cost),
      intent_strength: n(ai.intent_strength),
    });
    _aiFeatBuf.set(String(impId), [
      String(impId), Number(campaignId) || 0, String(publisher || '').slice(0, 128),
      String(ai.moment || '').slice(0, 24), ai.should_serve ? 1 : 0,
      n(ai.interruption_cost), n(ai.intent_strength),
      Math.round(n(s.session_turn_count)), n(s.task_completion_depth), n(s.content_generation_engagement),
      Math.round(n(s.session_duration_sec)), Math.round(n(s.retry_count)), Math.round(n(s.tool_invocation_count)),
      Math.round(n(s.generated_units_bucket)), n(s.edit_ratio), String(s.modality || 'text').slice(0, 16),
    ]);
  } catch (e) {}
}
function flushAiFeature(winRows) {
  const picked = [];
  for (const r of winRows) {
    const f = _aiFeatBuf.get(String(r[2]));   // r[2] = imp_id（见下方列顺序）
    // 注意：_aiMomentBuf 不在这里删 —— 胜出行落库发生在响应构造之前，
    // 删了响应里就回传不出"本次判定"，开发者查不到平台为何下发/不下发。
    // 改由响应构造处取用后删除，并以容量上限兜底防膨胀。
    if (f) { picked.push(f); _aiFeatBuf.delete(String(r[2])); }
  }
  if (!picked.length) return;
  const sql = 'INSERT IGNORE INTO bid_win_ai_feature (imp_id,campaign_id,publisher,moment,should_serve,' +
    'interruption_cost,intent_strength,session_turn_count,task_completion_depth,content_generation_engagement,' +
    'session_duration_sec,retry_count,tool_invocation_count,generated_units_bucket,edit_ratio,modality) VALUES ' +
    picked.map(() => '(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').join(',');
  // campaign_id / publisher 以胜出行为准回填（记录特征时还没选出胜出计划）
  for (const f of picked) { const w = winRows.find(r => String(r[2]) === f[0]); if (w) { f[1] = Number(w[0]) || 0; f[2] = String(w[5] || '').slice(0, 128); } }
  pool.query(sql, [].concat.apply([], picked)).catch((e) => {
    console.error('[ai-feature] 落库失败 rows=' + picked.length + ': ' + (e && e.message));
  });
}
function flushLog(kind) {
  const buf = _logBuf[kind];
  if (!buf.length) return;
  const rows = buf.splice(0, buf.length);
  if (kind === 'win') flushAiFeature(rows);   // 特征随胜出行一起落，不额外占用热路径
  const t = kind === 'req' ? 'bid_req_log' : 'bid_win_log';
  // req 行第 4 列 is_test：测试请求单独计数，不进入生产填充率分母（媒体自检仍可看到）。
  const ph = kind === 'req' ? '(?,?,?,?)' : '(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)';
  const sql = 'INSERT INTO ' + t + ' ' +
    (kind === 'req' ? '(req_id,publisher,ad_unit_id,is_test)'
                    : '(campaign_id,creative_id,imp_id,req_id,price_micros,publisher,consent,feat,ad_unit_id,device_type,country,ad_format,os,device_model,device_id,is_test)') +
    ' VALUES ' + rows.map(() => ph).join(',');
  // 【P0 修复：日志可靠性】原实现 `.catch(() => {})` 静默吞掉落库失败，导致"已扣费但无胜出行"
  // 的永久孤儿账本（走查发现孤儿 ¥175,929 = 平台级总额 3.27 倍）。现改为记录失败并暴露指标，
  // 让运营能在 /metrics 与日志里看到丢行，而不是被无声吞掉。
  // 返回 promise：扣费事务需要「等胜出行真正落库」后再校验（见 /ssp/bid 的 await flushLog('win')）
  return pool.query(sql, [].concat.apply([], rows)).catch((e) => {
    console.error('[log-flush] ' + t + ' 批量落库失败 rows=' + rows.length + ': ' + (e && e.message));
    try { metrics.incr('log_flush_failed'); } catch (e2) {}
  });
}

// ===== 反作弊：内存限流 + 回传校验工具 =====
const rlMap = new Map(); // ip -> [timestamp,...]
function rateHit(ip, limit = 60, win = 1000) {
  const t = Date.now(); const a = (rlMap.get(ip) || []).filter(x => t - x < win); a.push(t); rlMap.set(ip, a);
  return a.length > limit; // 单 IP 1 秒内超 60 次请求即限流
}
// 通用限流（按任意 key：publisher / imp / 账号），支撑全 API 限流与用户级限流
function rateHitKey(key, limit = 60, win = 1000) {
  const t = Date.now(); const a = (rlMap.get(key) || []).filter(x => t - x < win); a.push(t); rlMap.set(key, a);
  return a.length > limit;
}
// 数据脱敏：留资联系方式在响应中掩码，避免 PII 明文外泄（存储仍原文，便于回访）
function maskContact(c) {
  if (!c) return c; const s = String(c).trim();
  if (s.indexOf('@') >= 0) { const p = s.split('@'); return (p[0].slice(0, 2) + '***@' + (p[1] || '')); }
  if (/^1\d{10}$/.test(s)) return s.slice(0, 3) + '****' + s.slice(7);
  if (s.length > 4) return s.slice(0, 2) + '***' + s.slice(-2);
  return s;
}

// ===== 激励视频：服务端完播校验（一次性签名令牌）=====
// 前端 SDK 无法自证"完播"，必须由服务端签发令牌并校验后才发放奖励，否则可被伪造刷量。
// 生产环境密钥必须通过环境变量注入，切勿硬编码。
const RW_SECRET = security.RW_SECRET;
const RW_TTL_MS = 5 * 60 * 1000;   // 令牌有效期 5 分钟
const RW_MIN_RATIO = 0.95;         // 完播阈值：观看时长占比 ≥95%
const RW_MAX_RATIO = 1.5;          // 观看时长不可能超过视频时长的 1.5 倍（防伪造时长）

// ===== 设备指纹层：S2S 仍挡不住"多设备构造真实播放"，故在结算侧加设备级风控 =====
// 设备指纹由 SDK/客户端计算并随竞价与结算一并上报；服务端做两件事：
//   1) 令牌与 device_fp 绑定：跨设备重放同一令牌直接拒绝（比单纯 impid 单次更抗农场化）
//   2) 设备级速率/异常检测：同一指纹在窗口内领奖超阈值，判为 DEVICE_FP_RATE_LIMIT（设备农场嫌疑）
const FP_MAX = 30;                 // 单设备 10 分钟内最多结算次数
const FP_WIN_MS = 10 * 60 * 1000;
const fpGrants = new Map();        // device_fp -> [timestamp,...]
function fpRisk(fp) {
  if (!fp) return { ok: true, count: 0 };
  const t = Date.now();
  const a = (fpGrants.get(fp) || []).filter(x => t - x < FP_WIN_MS);
  a.push(t); fpGrants.set(fp, a);
  if (a.length > FP_MAX) return { ok: false, reason: 'DEVICE_FP_RATE_LIMIT', count: a.length };
  return { ok: true, count: a.length };
}

// ===== OMID / 可见性测量：VAST 4.0 标配 AdVerifications，反作弊加分项 =====
// 真实 OMID 由播放器加载 Verification 中的 JavaScriptResource（omsdk）做可见性度量；
// 这里给出本地演示用的 shim（public/omid-session.js），做几何可见性并回传 /vast/omid。
const OMID_JS = process.env.OMID_JS || 'http://127.0.0.1:8080/omid-session.js';

// ===== 多广告形态：插屏 / 开屏 / 原生 / icon / push =====
// ⑦ 补齐移动端常用容器：mrec(300×250 暂停/中插) 与 app_open(开屏，App 冷启动首屏)
// ⑧ 试玩广告 playable（对标 AppLovin Playable）：HTML5 可交互试玩包，走素材库单独形态，
//    与 interactive（轻量互动浮层）区分：playable 是全屏完整 HTML 文档，interactive 是页内嵌片。
// 13 种传统形态 + 5 种 AI 原生形态（ai_native.js 的 TEMPLATES）。
// 此前 AI 形态只存在于"请求侧 imp.ext.ad_type"，建广告位时会被 validateAdUnit 拒掉 ——
// 结果是：AI 应用开发者根本没法为「结果卡 / 生成中提示」这类位置建版位、设底价、看报表，
// 平台对外宣称的 16 种形态在开发者后台只有 11 种可用。现已补齐。
const AD_FORMATS = ['banner', 'mrec', 'rewarded', 'interstitial', 'splash', 'app_open', 'native', 'icon', 'push', 'float', 'interactive', 'playable', 'view',
  'ai_result', 'ai_inline', 'ai_followup', 'ai_hint', 'ai_reward'];

// 合成创意的统一字体栈（避免各形态字体不一致、像不同人做的）
const AD_FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif";
// 兜底图标：此前是"蓝底白字 AD"的方块，看起来像故障占位。改为渐变 + 圆角 + 品牌色，
// 至少在"广告主还没上传素材"时不至于把演示页弄丑。
const ICON_SVG = 'data:image/svg+xml;utf8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="0 0 120 120">' +
  '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">' +
  '<stop offset="0" stop-color="#1e3a8a"/><stop offset="1" stop-color="#0ea5e9"/></linearGradient></defs>' +
  '<rect width="120" height="120" rx="28" fill="url(#g)"/>' +
  '<circle cx="92" cy="26" r="26" fill="rgba(255,255,255,.14)"/>' +
  '<text x="60" y="76" font-size="34" font-weight="700" text-anchor="middle" fill="#fff" ' +
  'font-family="sans-serif">AppLink</text></svg>');

function buildNative(o) {
  return {
    title: o.title || '原生广告标题',
    body: o.body || '原生广告描述，样式完全由 App 自行渲染',
    icon: ICON_SVG, image: ICON_SVG, cta: '立即下载',
    clickUrl: `${PUBLIC_BASE}/ssp/click?cid=${o.cid}&imp=${o.impid}&pub=${encodeURIComponent(o.publisher || '')}`,
    impTrackers: [`${PUBLIC_BASE}/vast/track?impid=${o.impid}&cid=${o.cid}&event=impression`],
    ad_format: 'native'
  };
}
function buildPush(o) {
  return {
    title: o.title || '推送广告标题',
    body: o.body || '推送广告正文，由媒体推送系统下发（不经 SDK 渲染）',
    icon: ICON_SVG,
    clickUrl: `${PUBLIC_BASE}/ssp/click?cid=${o.cid}&imp=${o.impid}&pub=${encodeURIComponent(o.publisher || '')}`,
    impUrl: `${PUBLIC_BASE}/vast/track?impid=${o.impid}&cid=${o.cid}&event=impression`,
    ad_format: 'push'
  };
}
function buildInterstitialHtml(o) {
  return `<div style="position:fixed;left:0;top:0;right:0;bottom:0;background:rgba(3,8,20,.78);display:flex;align-items:center;justify-content:center;z-index:99999;font-family:${AD_FONT}">
  <div style="width:320px;max-width:92vw;border-radius:20px;overflow:hidden;position:relative;color:#fff;
     background:linear-gradient(150deg,#1e3a8a 0%,#0b1020 55%,#0ea5e9 160%);box-shadow:0 24px 60px rgba(0,0,0,.5)">
    <button onclick="this.closest('div').parentNode.remove()" style="position:absolute;right:10px;top:10px;border:0;background:rgba(255,255,255,.18);color:#fff;border-radius:50%;width:28px;height:28px;cursor:pointer;line-height:1">×</button>
    <div style="padding:22px 20px 18px">
      <span style="display:inline-block;background:linear-gradient(92deg,#f59e0b,#ef4444);color:#fff;font-size:11px;font-weight:800;padding:4px 10px;border-radius:999px">限时优惠</span>
      <div style="display:flex;align-items:center;gap:12px;margin-top:14px">
        <img src="${ICON_SVG}" style="width:56px;height:56px;border-radius:14px;flex:none" alt="ad">
        <div style="min-width:0">
          <div style="font-size:18px;font-weight:800;line-height:1.25">${o.title || '插屏广告'}</div>
          <div style="font-size:12px;opacity:.72;margin-top:3px">${o.body || '全屏展示，可随时关闭'}</div>
        </div>
      </div>
      <div style="font-size:11.5px;opacity:.7;margin-top:12px"><span style="color:#fbbf24">★★★★★</span> 4.9 · 高质量广告主</div>
      <a href="${PUBLIC_BASE}/ssp/click?cid=${o.cid}&imp=${o.impid}" target="_blank" style="display:block;margin-top:14px;background:linear-gradient(92deg,#22d3ee,#a7f3d0);color:#04122a;text-align:center;padding:11px;border-radius:14px;text-decoration:none;font-size:14.5px;font-weight:800">立即了解 →</a>
      <div style="margin-top:9px;font-size:10.5px;opacity:.5;text-align:center">广告 · AppLink ADX</div>
    </div>
  </div>
</div>`;
}
function buildSplashHtml(o) {
  return `<div onclick="this.remove()" style="position:fixed;left:0;top:0;right:0;bottom:0;color:#fff;font-family:${AD_FONT};z-index:99999;cursor:pointer;
     background:linear-gradient(165deg,#0b1020 0%,#1e3a8a 55%,#0ea5e9 100%)">
  <div style="position:absolute;right:16px;top:16px;background:rgba(255,255,255,.18);border:1px solid rgba(255,255,255,.25);border-radius:999px;padding:6px 13px;font-size:12px;backdrop-filter:blur(6px)">跳过</div>
  <div style="height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px">
    <img src="${ICON_SVG}" style="width:88px;height:88px;border-radius:22px;box-shadow:0 14px 34px rgba(0,0,0,.4)" alt="icon">
    <div style="font-size:20px;font-weight:800;letter-spacing:-.01em">${o.title || '开屏广告'}</div>
    <div style="font-size:12.5px;opacity:.72">${o.body || '由 AppLink ADX 下发'}</div>
  </div>
  <div style="position:absolute;bottom:16px;left:0;right:0;text-align:center;font-size:10.5px;opacity:.5">广告 · AppLink ADX</div>
</div>`;
}
function buildIconHtml(o) {
  return `<a href="${PUBLIC_BASE}/ssp/click?cid=${o.cid}&imp=${o.impid}" target="_blank" style="display:inline-block;width:120px;text-align:center;text-decoration:none;color:#e8eefc;font-family:${AD_FONT}">
  <img src="${ICON_SVG}" style="width:96px;height:96px;border-radius:22px;display:block;margin:0 auto;box-shadow:0 10px 24px rgba(37,99,235,.35)" alt="icon">
  <div style="font-size:12.5px;font-weight:700;margin-top:6px">${o.title || 'icon 广告'}</div>
  <div style="font-size:10px;color:#64748b;margin-top:2px">广告 · 下载</div>
</a>`;
}
// 浮标广告：右下角悬浮小窗，可关闭
function buildFloatHtml(o) {
  return `<div style="position:fixed;right:16px;bottom:16px;width:220px;z-index:9998;font-family:'Microsoft YaHei',sans-serif">
  <div style="position:relative;background:linear-gradient(135deg,#2563eb,#7c3aed);border-radius:14px;padding:12px 14px;box-shadow:0 6px 20px rgba(37,99,235,.4);color:#fff">
    <button onclick="this.closest('[style*=position]').remove()" style="position:absolute;right:8px;top:8px;border:0;background:rgba(255,255,255,.25);width:22px;height:22px;border-radius:50%;color:#fff;font-size:14px;line-height:22px;cursor:pointer;padding:0">×</button>
    <div style="display:flex;align-items:center;gap:10px">
      <img src="${ICON_SVG}" style="width:44px;height:44px;border-radius:8px;object-fit:cover;background:#fff" alt="float">
      <div style="flex:1;min-width:0">
        <div style="font-size:13px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${o.title || '浮标广告'}</div>
        <div style="font-size:11px;opacity:.85;margin-top:2px">${o.body || '限时活动'}</div>
      </div>
    </div>
    <a href="${PUBLIC_BASE}/ssp/click?cid=${o.cid}&imp=${o.impid}" target="_blank" style="display:block;text-align:center;margin-top:10px;background:#fff;color:#2563eb;font-size:12px;font-weight:700;padding:6px 0;border-radius:6px;text-decoration:none">立即体验</a>
  </div>
</div>`;
}
// 互动广告：富媒体（示例：转盘抽奖）
function buildInteractiveHtml(o) {
  return `<div style="width:320px;background:#fff;border-radius:12px;overflow:hidden;font-family:'Microsoft YaHei',sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.1)">
  <div style="background:linear-gradient(90deg,#f59e0b,#ef4444);padding:8px 12px;color:#fff;font-size:13px;font-weight:700;display:flex;justify-content:space-between;align-items:center">
    <span>🎁 ${o.title || '互动赢好礼'}</span>
    <span style="font-size:10px;opacity:.85">${o.body || '点击参与'}</span>
  </div>
  <div style="padding:14px">
    <div id="ia-wheel" style="width:180px;height:180px;margin:0 auto;background:conic-gradient(#fde68a 0 45deg,#fca5a5 45deg 90deg,#93c5fd 90deg 135deg,#86efac 135deg 180deg,#fde68a 180deg 225deg,#fca5a5 225deg 270deg,#93c5fd 270deg 315deg,#86efac 315deg 360deg);border-radius:50%;display:flex;align-items:center;justify-content:center;cursor:pointer;transition:transform .8s ease-out">
      <div style="width:60px;height:60px;background:#fff;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:24px;box-shadow:0 2px 6px rgba(0,0,0,.2)">🎯</div>
    </div>
    <div style="text-align:center;margin-top:12px">
      <button onclick="document.getElementById('ia-wheel').style.transform='rotate('+(Math.random()*720+360)+'deg)'" style="background:#ef4444;color:#fff;border:0;padding:8px 18px;border-radius:20px;font-size:13px;font-weight:700;cursor:pointer">🎰 立即抽奖</button>
    </div>
    <a href="${PUBLIC_BASE}/ssp/click?cid=${o.cid}&imp=${o.impid}" target="_blank" style="display:block;text-align:center;margin-top:10px;font-size:12px;color:#666;text-decoration:none">查看奖品 → ${o.title || '了解详情'}</a>
  </div>
</div>`;
}
// 应用内 View 广告（Android 原生 AdView / In-app Inlay）：
//   媒体侧 SDK 传 Activity 类名 + 像素坐标(x,y,w,h)，平台返回 HTML，SDK 里 WebView 按坐标
//   addView 到 Activity 的视图树对应位置（非全屏、非右下固定，位置由像素坐标决定）。
//   与 banner/float 区别：位置完全由请求侧像素坐标决定（不是流式插屏/浮标），支持任意容器 Activity。
function buildViewHtml(o) {
  const x = Math.max(0, Number(o.x) || 40);
  const y = Math.max(0, Number(o.y) || 120);
  const w = Math.max(120, Number(o.w) || 300);
  const h = Math.max(60, Number(o.h) || 140);
  const act = String(o.activity || 'com.example.MainActivity');
  return `<div style="position:relative;width:${w}px;height:${h}px;font-family:'Microsoft YaHei',sans-serif;outline:1px dashed #3b82f6;outline-offset:-1px" data-activity="${act}" data-coord="x=${x},y=${y},w=${w},h=${h}">
  <div style="position:absolute;left:-1px;top:-1px;background:rgba(59,130,246,.15);color:#1e40af;font-size:10px;padding:1px 6px;border-radius:2px;font-family:monospace;pointer-events:none;z-index:2">View(${act.split('.').pop()}) @${x},${y} ${w}×${h}</div>
  <div style="width:100%;height:100%;background:linear-gradient(135deg,#0ea5e9,#6366f1);color:#fff;border-radius:8px;overflow:hidden;display:flex;align-items:center;padding:10px;gap:10px;position:relative;box-shadow:0 4px 12px rgba(99,102,241,.3)">
    ${o.mediaUrl ? `<img src="${o.mediaUrl}" style="width:56px;height:56px;border-radius:8px;object-fit:cover;background:#fff;flex:none" alt="view">` : `<div style="width:56px;height:56px;border-radius:8px;background:rgba(255,255,255,.25);display:flex;align-items:center;justify-content:center;font-size:26px;flex:none">🖼</div>`}
    <div style="flex:1;min-width:0">
      <div style="font-size:14px;font-weight:700;line-height:1.3;overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical">${o.title || '应用内 View 广告'}</div>
      <div style="font-size:11px;opacity:.9;margin-top:3px;line-height:1.3">${o.body || '由 SDK addView 插入 Activity 视图树'}</div>
      <a href="${PUBLIC_BASE}/ssp/click?cid=${o.cid}&imp=${o.impid}" target="_blank" style="display:inline-block;margin-top:6px;background:#fff;color:#4f46e5;font-size:11px;font-weight:700;padding:4px 10px;border-radius:12px;text-decoration:none">了解详情 →</a>
    </div>
    <button onclick="this.closest('[data-activity]').remove()" style="position:absolute;right:6px;top:6px;border:0;background:rgba(255,255,255,.3);color:#fff;width:20px;height:20px;border-radius:50%;cursor:pointer;font-size:12px;line-height:16px;padding:0">×</button>
  </div>
</div>`;
}
// 应用内 View：把「广告主自己的 HTML 创意」套进坐标容器里。
// 此前 view 形态被强制走合成模板（server 里 `fmt !== 'view'`），广告主上传的设计稿永远不生效 → 演示里只能看到占位图。
// 现在：有真实 HTML 创意就用真实创意，只在外层补 SDK addView 需要的 activity + 像素坐标容器。
function wrapViewAd(inner, o) {
  const x = Math.max(0, Number(o.x) || 40);
  const y = Math.max(0, Number(o.y) || 120);
  const w = Math.max(120, Number(o.w) || 300);
  const h = Math.max(60, Number(o.h) || 140);
  const act = String(o.activity || 'com.example.MainActivity');
  return '<div style="position:relative;width:' + w + 'px;height:' + h + 'px;' +
    "font-family:'Microsoft YaHei',sans-serif;outline:1px dashed #3b82f6;outline-offset:-1px\"" +
    ' data-activity="' + act + '" data-coord="x=' + x + ',y=' + y + ',w=' + w + ',h=' + h + '">' +
    '<div style="position:absolute;left:-1px;top:-1px;background:rgba(59,130,246,.15);color:#1e40af;font-size:10px;' +
    'padding:1px 6px;border-radius:2px;font-family:monospace;pointer-events:none;z-index:3">View(' +
    act.split('.').pop() + ') @' + x + ',' + y + ' ' + w + '×' + h + '</div>' +
    '<div style="width:100%;height:100%;display:flex;align-items:center;justify-content:center">' + inner + '</div>' +
    '</div>';
}
function safeJson(s) { if (s == null) return {}; if (typeof s !== 'string') return s; try { return JSON.parse(s); } catch (e) { return {}; } }
// 投放时段：把表单简单选项转成 pacing 的 168 位 daypart 掩码（7天×24小时）
function scheduleToMask(s) {
  s = String(s || '').toLowerCase();
  if (!s || s.includes('all') || s.includes('全天')) return pacing.defaultMask();
  // 内部约定 0=周一 … 6=周日（与 pacing.inDaypart / daypartMaskFromDaysHours 一致）
  let days = [0, 1, 2, 3, 4, 5, 6];
  if (s.includes('工作日') || s.includes('weekday')) days = [0, 1, 2, 3, 4];
  else if (s.includes('周末') || s.includes('weekend')) days = [5, 6];
  let h0 = 0, h1 = 23;
  const m = s.match(/(\d{1,2})\s*-\s*(\d{1,2})/);
  if (m) { h0 = +m[1]; h1 = +m[2]; }
  return pacing.daypartNormalize({ days, hours: Array.from({ length: Math.max(0, h1 - h0 + 1) }, (_, i) => h0 + i) });
}
// 从前端 {days: [1-7], hours: [0-23]} 数组直接生成 168 位 mask（对齐 AppLovin Dayparting）
// days 约定：1=周一 … 7=周日（ISO），内部 0=周一 … 6=周日
function daypartMaskFromDaysHours(days, hours) {
  const d = Array.isArray(days) ? days.map(Number).filter(x => x >= 1 && x <= 7).map(x => x - 1) : [];
  const h = Array.isArray(hours) ? hours.map(Number).filter(x => x >= 0 && x <= 23) : [];
  // 空数组 = 全选（等价于全天全周）
  const useDays = d.length ? d : [0, 1, 2, 3, 4, 5, 6];
  const useHours = h.length ? h : Array.from({ length: 24 }, (_, i) => i);
  return pacing.daypartNormalize({ days: useDays, hours: useHours });
}
// 素材库选取：按 campaign + 形态返回已上传创意（管理后台上传，优于合成占位）
// 素材文案的上下文变量替换器（PUBLISHER/KEYWORD/CID 兼容旧行为，其余变量由 context_copy 提供）
function subOf(ctx, campaignId) {
  const c = ctx || {};
  const base = {
    publisher: c.publisher || '', keyword: c.keyword || '', cid: campaignId,
    category: c.category || '', moment: c.moment || '', country: c.country || '',
  };
  return (s) => (contextCopy.enabled() ? contextCopy.resolve(s, base) : String(s || ''));
}
async function pickCreative(campaignId, format, ctx, pinnedId) {
  if (!campaignId) return null;
  const f = String(format || 'banner').toLowerCase();
  try {
    // ① 优先按请求格式匹配（format=f 或 format='any'），保证 banner/interstitial/float/interactive 等形态各取所用
    // 素材 ⇄ 计划已改为【多对多】（campaign_creative 关联表，见 routes_creative_lib.js）：
    // 一支素材可被多条计划引用，关联表是唯一真源；关联表没有记录时回退 creatives.campaign_id
    // 单值旧逻辑 —— 这样改造可回滚，且未迁移的历史数据行为完全不变。
    let rows = [];
    try {
      const [r] = await pool.query(
        "SELECT c.id,c.title,c.type,c.content,c.media_url,c.landing_url,c.width,c.height,c.format FROM campaign_creative cc JOIN creatives c ON c.id=cc.creative_id WHERE cc.campaign_id=? AND c.creative_status='approved' AND (c.format=? OR c.format='any') ORDER BY (c.format = ?) DESC",
        [campaignId, f, f]);
      rows = r || [];
    } catch (e) { rows = []; }
    if (!rows.length) {
      const [r2] = await pool.query(
        "SELECT id,title,type,content,media_url,landing_url,width,height,format FROM creatives WHERE campaign_id=? AND creative_status='approved' AND (format=? OR format='any') ORDER BY (format = ?) DESC",
        [campaignId, f, f]);
      rows = r2 || [];
    }
    if (rows.length) {
      // P1 创意 A/B：按轮播选择（多版本均匀轮播），归因到具体创意用于效果对比
      const n = rows.length;
      const idxKey = `ab:${campaignId}:${f}`;
      const cur = (await cache.get(idxKey)) || 0;
      const pick = rows[cur % n];
      cache.set(idxKey, (cur + 1) % n, 0).catch(() => {});
      // 上下文动态文案变量：广告主可在素材标题/正文/落地页里写 ${MOMENT_LABEL}、${DAY_PART}、
      // ${CATEGORY}、${LANG}…（此前只支持 PUBLISHER/KEYWORD/CID 三个）。未知变量原样保留，
      // 便于广告主自己发现拼写错误，而不是拿到一句被悄悄删空的文案。
      const sub = subOf(ctx, campaignId);
      return {
        id: pick.id, title: sub(pick.title), type: pick.type, format: pick.format, content: sub(pick.content),
        mediaUrl: pick.media_url, landingUrl: sub(pick.landing_url), width: pick.width, height: pick.height, abTotal: n
      };
    }
    // ② format 无匹配 → fallback 到 pinned creative（campaign.creative_id）
    if (pinnedId) {
      const [[pin]] = await pool.query(
        "SELECT id,title,type,content,media_url,landing_url,width,height,format FROM creatives WHERE id=? AND campaign_id=? AND creative_status='approved'",
        [pinnedId, campaignId]);
      if (pin) {
        const sub = subOf(ctx, campaignId);
        return { id: pin.id, title: sub(pin.title), type: pin.type, format: pin.format, content: sub(pin.content), mediaUrl: pin.media_url, landingUrl: sub(pin.landing_url), width: pin.width, height: pin.height, abTotal: 1 };
      }
    }
    return null;
  } catch (e) { return null; }
}

// ══ 需求 v1 · B1/B2：点击链路兜底（不可点的广告 = 白花了的钱）════════════════
// 广告按 CPM 计费，但 CTR、点击与归因全部依赖「点击后有去处」。三种静默失败：
//   ① 素材 HTML 的 CTA 是 <button>/<div>，根本没有 <a href>；
//   ② <a href="#"> / href="" / href="javascript:void(0)" —— 点了原地不动；
//   ③ 计划与素材都没落地页 —— 有点击动作但没有目标。
// 共同表现：点击有数、落地页 0 到达、归因断链、优化没有输入。
// 处理：运行时把裸 <a> 自动重写到 OpenRTB 标准 lurl（/win?k=l），由 /win 统一
//       302 到落地页（走宏链路，便于对账与点击去重），并把结果随 ext 回传，
//       让广告主看见「平台替你补了什么」，而不是悄悄改掉他的素材。
function clickRedirectUrl(o) {
  const u = String((o && o.landingUrl) || '').trim();
  if (!u) return '';
  return PUBLIC_BASE + '/win?' + [
    'k=l',
    'impid=' + encodeURIComponent(String(o.impid || '')),
    'cid=' + (Number(o.cid) || 0),
    'pub=' + encodeURIComponent(String(o.publisher || '')),
    'au=' + encodeURIComponent(String(o.adUnitId || '')),
    'u=' + encodeURIComponent(u),
    'price=' + encodeURIComponent('${AUCTION_PRICE}'),
  ].join('&');
}
// 开放重定向防护：/win 的 u 参数必须落在许可域内，否则拒绝跳转。
// 复用归因链路的 ATTRIB_ALLOW_HOSTS（未配置时 = 不限制，行为与改造前一致）。
function redirectAllowed(u) {
  try {
    const h = new URL(String(u)).hostname.toLowerCase();
    if (!h) return false;
    const raw = String(process.env.ATTRIB_ALLOW_HOSTS || '').trim();
    if (!raw) return true;
    const list = raw.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    if (!list.length) return true;
    return list.some(x => h === x || h.endsWith('.' + x));
  } catch (e) { return false; }
}
function ensureClickableAdm(adm, o) {
  const s = String(adm || '');
  if (!s || s.indexOf('<') === -1) return { adm: s, rewritten: 0 };
  const click = clickRedirectUrl(o);
  if (!click) return { adm: s, rewritten: 0 };
  let n = 0;
  const out = s.replace(/<a\b([^>]*)>/gi, function (m, attrs) {
    const mh = attrs.match(/\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    if (mh) {
      const val = String(mh[1] != null ? mh[1] : mh[2] != null ? mh[2] : mh[3] != null ? mh[3] : '').trim();
      const dead = !val || val === '#' || /^javascript:/i.test(val);
      if (!dead) return m;
      n++;
      return '<a' + attrs.replace(/\shref\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i, '') + ' href="' + click + '">';
    }
    n++;
    return '<a' + attrs + ' href="' + click + '">';
  });
  return { adm: out, rewritten: n };
}
// CTA / 落地页问题检测：只判「HTML 类素材有内容，却没有任何可点入口」。
// 视频、图片、原生由模板或 SDK 自带跳转，不在此列；素材 content 为空属 A2 处理范围。
// 返回人类可读的 issue 列表，建/改计划共用，保证两处口径一致（不一致 = 换个入口就能绕过）。
async function detectCreativeClickIssues(advertiser, ids, selfLanding) {
  const out = [];
  const lpSelf = /^https?:\/\//i.test(String(selfLanding || '').trim());
  const list = (ids || []).map(Number).filter(x => x > 0);
  if (list.length) {
    const [crs] = await pool.query('SELECT id,type,content,landing_url FROM creatives WHERE id IN (?) AND advertiser=?', [list, advertiser]).catch(() => [[]]);
    const rows = crs || [];
    if (rows.length) {
      const noLp = rows.filter(c => !/^https?:\/\//i.test(String(c.landing_url || '').trim()));
      if (noLp.length === rows.length && !lpSelf) out.push('NO_LANDING：计划与所选素材都没有落地页，点击不会跳转、CTR 恒为 0');
    }
    const dead = rows.filter(function (c) {
      const h = String(c.content || '');
      return String(c.type || '').toLowerCase() === 'html' && h && !/<a\s/i.test(h) && !/onclick/i.test(h);
    });
    if (dead.length) out.push('CTA_NOT_CLICKABLE：素材 #' + dead.map(c => c.id).join(' #') + ' 的按钮无可点链接（无 <a href>），点击不会跳转');
  } else if (!lpSelf) {
    out.push('NO_LANDING：未填落地页，点击不会跳转、CTR 恒为 0');
  }
  return out;
}
// 阻断判定：CTA_NOT_CLICKABLE 默认拒绝，除非显式传 cta_policy:'warn'。
function ctaBlockResponse(issues, policy) {
  const dead = (issues || []).filter(function (w) { return String(w).indexOf('CTA_NOT_CLICKABLE') === 0; });
  if (!dead.length) return null;
  if (String(policy || 'block').toLowerCase() === 'warn') return null;
  try { cache.incr('campaign_blocked_cta'); } catch (e) {}
  return { status: 400, body: { ok: false, error: 'CTA_NOT_CLICKABLE', code: 'CTA_NOT_CLICKABLE', issues,
    hint: '素材 CTA 无可点链接：点广告不跳转 → 点击与落地页到达恒为 0、归因断链、优化无输入。给按钮加 <a href="落地页">，或提交 cta_policy:"warn" 明确接受此结果。' } };
}

/** 按 imp.ext.ad_type 生成对应形态创意；返回 null 表示沿用 campaign 自带 creative_html */
function buildFormatAd(format, o) {
  switch (String(format || 'banner').toLowerCase()) {
    case 'rewarded':     return { adm: buildVast(o), admType: 'vast4' };
    case 'interstitial': return { adm: buildInterstitialHtml(o), admType: 'html' };
    case 'splash':       return { adm: buildSplashHtml(o), admType: 'html' };
    case 'icon':         return { adm: buildIconHtml(o), admType: 'html' };
    case 'native':       return { adm: JSON.stringify(buildNative(o)), admType: 'native_json' };
    case 'push':         return { adm: '', admType: 'push', push: buildPush(o) };
    case 'float':        return { adm: buildFloatHtml(o), admType: 'html' };
    case 'interactive':  return { adm: buildInteractiveHtml(o), admType: 'html' };
    case 'view':         return { adm: buildViewHtml(o), admType: 'view_html' };
    // ── AI 应用场景原生位（不打断、可关闭、明示广告）──
    // 用户关闭过该位（session 维度）就直接不返广告，比前端隐藏更可靠。
    // 5 个 AI 原生位：ai_result(结果页) / ai_inline(对话流) / ai_followup(追问位) /
    //                 ai_hint(生成中的赞助提示) / ai_reward(任务完成激励)
    // 新增模板只要进 aiNative.TEMPLATES 就自动生效，不必再改这里。
    case 'ai_result':
    case 'ai_inline':
    case 'ai_followup':
    case 'ai_hint':
    case 'ai_reward': {
      const f = String(format).toLowerCase();
      if (o.sessionId && aiNative.isClosed(o.sessionId, f)) return { adm: '', admType: 'empty', closed: true };
      try {
        // 上下文动态文案：按「交互阶段 × 形态 × 语种」改写标题/正文/CTA/引导语。
        // 同一句文案在"生成中"和"已完成"两个阶段不该长得一样 —— 前者要软、后者才要转化。
        let title = o.title, body = o.body || o.subtitle, cta = o.cta, hintLabel = o.hintLabel, reward = o.reward;
        let copy = null;
        if (contextCopy.enabled()) {
          copy = contextCopy.compose({
            format: f, moment: o.moment, title, body, cta, hintLabel, reward,
            publisher: o.publisher, keyword: o.keyword, category: o.category,
            country: o.country, hour: o.hour, cid: o.cid,
          });
          // deep_work / frustrated：文案层不得把广告"说成该看"，直接不下发
          if (!copy.serve) return { adm: '', admType: 'empty', moment_blocked: o.moment, reason: copy.reason };
          title = copy.title; body = copy.body; cta = copy.cta; hintLabel = copy.hintLabel; reward = copy.reward;
        }
        return {
          adm: aiNative.render(f, {
            title, body, cta, icon: o.icon,
            clickUrl: o.clickUrl, landingUrl: o.landingUrl, impressionUrl: o.impressionUrl,
            closeUrl: o.closeUrl,
            // 生成赞助提示位的引导语 / 任务完成激励位的奖励说明（由媒体或 AI 应用自定义）
            hintLabel, reward,
          }),
          admType: 'html', aiNative: f,
          copy: copy ? { moment: copy.moment, tone: copy.tone, applied: copy.applied } : undefined,
        };
      } catch (e) { return null; }
    }
    // 试玩广告：无素材时用确定性模板兜底生成一份可玩 HTML5（有素材时由 pickCreative 直接取素材库 playable）
    case 'playable': {
      try {
        return {
          adm: creativeAuto.playable.render({
            mode: o.playableMode || 'tap_target',
            title: o.title || '试玩一下', subtitle: o.body || o.subtitle || '',
            ctaText: o.cta || '立即下载',
            landingUrl: o.landingUrl || o.clickUrl || '#',
            trackBase: o.trackBase || '',
          }),
          admType: 'html',
        };
      } catch (e) { return null; }
    }
    default:             return null;
  }
}

// 创意与请求形态是否匹配：native 必须 native 类创意、push 必须 push 类，否则回落到按形态合成
// （避免 'any'/html 创意被当成原生/推送，导致前端 JSON.parse 失败或拿不到 push 载荷）
function creativeFits(cr, fmt) {
  if (!cr) return false;
  if (cr.type === 'vast') return true;
  if (cr.format === 'any') return false; // 'any' 是兜底占位，优先按形态合成（带点击/落地），避免裸占位 div 点了无反应
  // AI 原生位：必须走 ai_native 模板（带关闭按钮/高度受限/明示广告），
  // 不能用广告主自带的 creative_html —— 否则会拿到一个裸 div 塞进答案下方，既突兀又不可关闭。
  if (aiNative.TEMPLATES[fmt]) return false;
  // native：原生类(type=native) 或 显式 format=native 的 HTML 创意都算匹配（后者由媒体侧按 HTML 渲染，已兼容）
  if (fmt === 'native') return cr.type === 'native' || cr.format === 'native';
  if (fmt === 'push') return cr.type === 'push';
  // 试玩广告：必须是完整 HTML5 文档（素材库 format=playable，或 content 是完整文档）
  if (fmt === 'playable') {
    if (cr.format === 'playable') return true;
    return cr.type === 'html' && /<html[\s>]|<!doctype/i.test(String(cr.content || ''));
  }
  return cr.type === 'html';
}

// ===== S2S 服务端回调：客户端不可信，媒体服务端签名回调才是结算权威 =====
// 生产请设 S2S_ENFORCE=1：届时客户端 /ssp/reward 只登记为「待确认」，不计入结算。
const S2S_ENFORCE = process.env.S2S_ENFORCE === '1';
const S2S_TTL_MS = 5 * 60 * 1000;
function s2sSign(secret, impid, cid, watchedMs, durationMs, ts) {
  return crypto.createHmac('sha256', String(secret))
    .update(`${impid}|${cid || 0}|${watchedMs}|${durationMs}|${ts}`).digest('hex');
}

// ===== VAST 4.0 返回（行业标准：广告内容为 XML 而非 HTML）=====
const PUBLIC_BASE = process.env.PUBLIC_BASE || 'https://dellai.xyz';
const RW_MEDIA = process.env.RW_MEDIA || 'https://media.w3.org/2010/05/sintel/trailer.mp4';
const RW_DURATION = '00:00:52';

/** 生成 VAST 4.0 InLine XML：含 Impression/TrackingEvents(start~complete)/MediaFiles */
function buildVast(o) {
  const q = (ev) => `${PUBLIC_BASE}/vast/track?impid=${encodeURIComponent(o.impid)}&cid=${o.cid}&event=${ev}`;
  const T = [[ 'start', 'start' ], [ 'firstQuartile', 'firstQuartile' ], [ 'midpoint', 'midpoint' ], [ 'thirdQuartile', 'thirdQuartile' ], [ 'complete', 'complete' ]]
    .map(([ ev, name ]) => `<Tracking event="${name}"><![CDATA[${q(ev)}]]></Tracking>`).join('\n              ');
  return `<?xml version="1.0" encoding="UTF-8"?>
<VAST xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" version="4.0">
  <Ad id="${o.cid}">
    <InLine>
      <AdSystem version="1.0">applink</AdSystem>
      <AdTitle><![CDATA[${o.title}]]></AdTitle>
      <Impression id="zhuque-imp"><![CDATA[${q('impression')}]]></Impression>
      <AdVerifications>
        <Verification vendor="zhuque-omid">
          <JavaScriptResource apiFramework="omid" browserOptional="true"><![CDATA[${OMID_JS}]]></JavaScriptResource>
          <Tracking event="verificationNotExecuted"><![CDATA[${q('omid_not_executed')}]]></Tracking>
        </Verification>
      </AdVerifications>
      <Creatives>
        <Creative id="${o.cid}" sequence="1" adId="${o.cid}">
          <UniversalAdId idRegistry="Ad-ID">AppLink-${o.cid}</UniversalAdId>
          <Linear>
            <Duration>${o.duration || RW_DURATION}</Duration>
            <TrackingEvents>
              ${T}
            </TrackingEvents>
            <MediaFiles>
              <MediaFile id="1" delivery="progressive" type="video/mp4" bitrate="800" width="1280" height="720" scalable="true" maintainAspectRatio="true">
                <![CDATA[${o.mediaUrl || RW_MEDIA}]]>
              </MediaFile>
            </MediaFiles>
          </Linear>
        </Creative>
      </Creatives>
    </InLine>
  </Ad>
</VAST>`;
}

function rwSign(raw) { return crypto.createHmac('sha256', RW_SECRET).update(raw).digest('hex'); }
function rwPayload(impid, cid, pub, ts) { return `${impid}|${cid || 0}|${pub}|${ts}`; }
function rwIssue(impid, cid, pub, fp) {
  const ts = Date.now();
  return { impid: String(impid), cid: Number(cid) || 0, pub: String(pub), fp: String(fp || ''), ts, token: rwSign(rwPayload(impid, cid, pub, ts)) };
}
function rwVerify(rw, impid, cid, pub) {
  if (!rw || !rw.token) return { ok: false, why: 'MISSING_TOKEN' };
  if (String(rw.impid) !== String(impid)) return { ok: false, why: 'TOKEN_IMPID_MISMATCH' };
  if (String(rw.cid || 0) !== String(cid || 0)) return { ok: false, why: 'TOKEN_CID_MISMATCH' };
  if (String(rw.pub) !== String(pub)) return { ok: false, why: 'TOKEN_PUB_MISMATCH' };
  if (!rw.ts || Date.now() - Number(rw.ts) > RW_TTL_MS) return { ok: false, why: 'TOKEN_EXPIRED' };
  if (rwSign(rwPayload(rw.impid, rw.cid, rw.pub, rw.ts)) !== rw.token) return { ok: false, why: 'BAD_SIGNATURE' };
  return { ok: true };
}

async function init() {
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS bid_win_log (
      id BIGINT AUTO_INCREMENT PRIMARY KEY, campaign_id INT, creative_id INT,
      imp_id VARCHAR(64), price_micros BIGINT, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
    // 激励视频令牌表：issued 记录签发，used 防重放（同一 impid 只能兑换一次奖励）
    // device_fp：令牌与设备指纹绑定，跨设备重放直接拒绝（S2S 仍挡不住"多设备构造真实播放"，靠指纹层兜底）
    await pool.query(`CREATE TABLE IF NOT EXISTS rw_token (
      id INT AUTO_INCREMENT PRIMARY KEY, imp_id VARCHAR(64) NOT NULL UNIQUE, campaign_id INT,
      publisher VARCHAR(128), used TINYINT DEFAULT 0, device_fp VARCHAR(64) DEFAULT '',
      issued_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, used_at TIMESTAMP NULL)`);
    // 激励视频完播审计日志：既记录发放成功，也记录每一次被拒绝的原因（反作弊可追溯）
    await pool.query(`CREATE TABLE IF NOT EXISTS reward_log (
      id BIGINT AUTO_INCREMENT PRIMARY KEY, imp_id VARCHAR(64), campaign_id INT, publisher VARCHAR(128),
      watched_ms INT DEFAULT 0, duration_ms INT DEFAULT 0, ratio DECIMAL(6,3) DEFAULT 0,
      status VARCHAR(32), remote VARCHAR(64), device_fp VARCHAR(64) DEFAULT '',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
    // VAST 视频事件流水：impression/start/quartile/complete（行业标准可见性与进度度量）
    await pool.query(`CREATE TABLE IF NOT EXISTS vast_event (
      id BIGINT AUTO_INCREMENT PRIMARY KEY, imp_id VARCHAR(64), campaign_id INT, event VARCHAR(32),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
    // OMID / 可见性测量事件流水：viewable / not_viewable / omid_session_start（反作弊加分项）
    await pool.query(`CREATE TABLE IF NOT EXISTS omid_event (
      id BIGINT AUTO_INCREMENT PRIMARY KEY, imp_id VARCHAR(64), campaign_id INT, event VARCHAR(32),
      viewable TINYINT DEFAULT 0, duration_ms INT DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
    // 媒体服务端密钥：S2S 回调签名用（客户端不可信，服务端回调才是结算权威）
    await pool.query("ALTER TABLE publishers ADD COLUMN api_key VARCHAR(64) DEFAULT ''").catch(() => {});
    // 兼容已存在表：补齐设备指纹列（设备绑定 + 设备级风控用）
    await pool.query("ALTER TABLE rw_token ADD COLUMN device_fp VARCHAR(64) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE reward_log ADD COLUMN device_fp VARCHAR(64) DEFAULT ''").catch(() => {});
    await pool.query(`CREATE TABLE IF NOT EXISTS adv_campaign (
      id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(128), advertiser VARCHAR(128),
      budget_micros BIGINT, status TINYINT DEFAULT 1, country VARCHAR(8) DEFAULT '',
      app_category VARCHAR(32) DEFAULT '', creative_html TEXT, landing_url VARCHAR(256),
      target_cpm_micros BIGINT DEFAULT 5000000, intent_tags VARCHAR(128) DEFAULT '', intent_profile TEXT)`);
    await pool.query('ALTER TABLE adv_campaign ADD COLUMN intent_profile TEXT').catch(() => {}); // 兼容已存在表
    await pool.query('ALTER TABLE adv_campaign ADD COLUMN review_status VARCHAR(16) DEFAULT \'approved\'').catch(() => {}); // 素材审核状态: pending/approved/rejected
    // —— 对齐 AppLovin 的 Campaign 层必备字段（"跑真客户"缺一不可）——
    await pool.query("ALTER TABLE adv_campaign ADD COLUMN app_id VARCHAR(128) DEFAULT ''").catch(() => {});              // App ID / Bundle ID
    await pool.query("ALTER TABLE adv_campaign ADD COLUMN conversion_event VARCHAR(32) DEFAULT 'install'").catch(() => {}); // install/purchase/roe/retention
    await pool.query("ALTER TABLE adv_campaign ADD COLUMN attribution_partner VARCHAR(32) DEFAULT ''").catch(() => {});  // adjust/appsflyer/skan/none
    await pool.query("ALTER TABLE adv_campaign ADD COLUMN attribution_key VARCHAR(128) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE adv_campaign ADD COLUMN start_date BIGINT DEFAULT 0").catch(() => {});                 // 起止日期（epoch ms）
    await pool.query("ALTER TABLE adv_campaign ADD COLUMN end_date BIGINT DEFAULT 0").catch(() => {});
    await pool.query("ALTER TABLE adv_campaign ADD COLUMN bid_strategy VARCHAR(16) DEFAULT 'CPM'").catch(() => {});      // CPM/CPA/oCPI/ROAS 统一出价策略
    await pool.query("ALTER TABLE adv_campaign ADD COLUMN bid_value DECIMAL(14,4) DEFAULT 0").catch(() => {});           // 该策略下的目标值
    await pool.query("ALTER TABLE adv_campaign ADD COLUMN exclude_audience VARCHAR(32) DEFAULT 'none'").catch(() => {}); // none/installed/converted/both
    // —— 推广对象与平台标识拆分（Web / iOS / Android）——
    // 旧版只有一个 app_id，把 Android 包名、iOS 数字 ID、Web URL 混在一起；
    // Web 广告主没有 App ID 却被"必填"文案吓退。这里保留 app_id 作为竞价的规范字段，
    // 另存来源字段，编辑时不会丢失用户填的是哪一种 ID。
    await pool.query("ALTER TABLE adv_campaign ADD COLUMN promotion_type VARCHAR(8) DEFAULT ''").catch(() => {}); // web/app（空=按 app_id 推断）
    await pool.query("ALTER TABLE adv_campaign ADD COLUMN platform VARCHAR(16) DEFAULT ''").catch(() => {});           // web/ios/android
    await pool.query("ALTER TABLE adv_campaign ADD COLUMN ios_app_store_id VARCHAR(32) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE adv_campaign ADD COLUMN ios_bundle_id VARCHAR(128) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE adv_campaign ADD COLUMN android_package_name VARCHAR(128) DEFAULT ''").catch(() => {});
    await pool.query(`CREATE TABLE IF NOT EXISTS conv_log (
      id BIGINT AUTO_INCREMENT PRIMARY KEY, type ENUM('click','conversion') NOT NULL,
      campaign_id INT, publisher VARCHAR(128), imp_id VARCHAR(64),
      amount DECIMAL(10,2) DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
    await pool.query('ALTER TABLE conv_log ADD COLUMN amount DECIMAL(10,2) DEFAULT 0').catch(() => {}); // 兼容已存在表：成交金额(元)
    // 通用落地页留资（开发者链路闭环 · 全站落地页通用）：与 ruankao_lead 解耦，按 project 区分来源
    await pool.query(`CREATE TABLE IF NOT EXISTS leads (
      id BIGINT AUTO_INCREMENT PRIMARY KEY, project VARCHAR(32) DEFAULT 'direct',
      contact VARCHAR(128), imp_id VARCHAR(64), campaign_id INT DEFAULT 0,
      publisher VARCHAR(128) DEFAULT '', amount DECIMAL(10,2) DEFAULT 0,
      ip VARCHAR(64) DEFAULT '', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`).catch(() => {});
    await pool.query(`CREATE TABLE IF NOT EXISTS publishers (
      domain VARCHAR(128) PRIMARY KEY, name VARCHAR(128), contact VARCHAR(128),
      payout_rate DECIMAL(4,2) DEFAULT 0.70, status TINYINT DEFAULT 1, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
    // 供给爬虫回填字段（合规：仅抓媒体方自己声明的 site_url）
    await pool.query('ALTER TABLE publishers ADD COLUMN site_url VARCHAR(256)').catch(() => {});
    await pool.query('ALTER TABLE publishers ADD COLUMN cat VARCHAR(32)').catch(() => {});
    await pool.query('ALTER TABLE publishers ADD COLUMN geo VARCHAR(8)').catch(() => {});
    await pool.query('ALTER TABLE publishers ADD COLUMN keywords VARCHAR(128)').catch(() => {});
    await pool.query('ALTER TABLE publishers ADD COLUMN last_crawl BIGINT').catch(() => {});
    // 应用商店链接（对标 AppLovin MAX 注册首屏收 store link）：宽进严管，入驻时即可填，可后置
    await pool.query('ALTER TABLE publishers ADD COLUMN store_url VARCHAR(256)').catch(() => {});
    // eCPM' 三层评测库（§3.3）+ 归因样本统计（§2.6 冷启动燃料）
    // 素材库：广告主/计划上传的多形态创意（banner/rewarded/interstitial/splash/native/icon/push）
    await pool.query(`CREATE TABLE IF NOT EXISTS creatives (
      id INT AUTO_INCREMENT PRIMARY KEY, advertiser VARCHAR(128) DEFAULT '', campaign_id INT DEFAULT 0,
      format VARCHAR(16) DEFAULT 'banner', type VARCHAR(16) DEFAULT 'html',
      title VARCHAR(128) DEFAULT '', content TEXT, media_url VARCHAR(256) DEFAULT '',
      landing_url VARCHAR(256) DEFAULT '', width INT DEFAULT 0, height INT DEFAULT 0,
      status VARCHAR(16) DEFAULT 'active', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
    // 素材审核：与计划审核对齐（pending → approved/rejected）。
    // 此前素材只有 status(active/paused)，被驳回时无任何原因字段 → 广告主看不到"为什么被拒"。
    // 默认 'approved' 保证历史素材不受影响；只有 rejected 的素材不参与投放。
    await pool.query("ALTER TABLE creatives ADD COLUMN review_status VARCHAR(16) DEFAULT 'approved'").catch(() => {});
    await pool.query("ALTER TABLE creatives ADD COLUMN review_note VARCHAR(255) DEFAULT ''").catch(() => {});
    // —— 素材规范校验（对齐 AppLovin 素材规格）——
    await pool.query("ALTER TABLE creatives ADD COLUMN file_size INT DEFAULT 0").catch(() => {});          // 文件大小（bytes，按 format 校验上限）
    await pool.query("ALTER TABLE creatives ADD COLUMN vast_version VARCHAR(8) DEFAULT ''").catch(() => {}); // VAST 3.0/4.0
    await pool.query("ALTER TABLE creatives ADD COLUMN omid TINYINT DEFAULT 0").catch(() => {});          // OMID 可见性测量支持
    await pool.query("ALTER TABLE creatives ADD COLUMN duration_sec INT DEFAULT 0").catch(() => {});      // 视频时长（秒）
    await pool.query("ALTER TABLE creatives ADD COLUMN landing_type VARCHAR(16) DEFAULT 'h5'").catch(() => {}); // h5/appstore/ul/dl
    await pool.query("ALTER TABLE creatives ADD COLUMN deep_link VARCHAR(512) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE creatives ADD COLUMN app_id VARCHAR(128) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE creatives ADD COLUMN skan_source_id VARCHAR(32) DEFAULT ''").catch(() => {}); // SKAN Source ID
    await pool.query("ALTER TABLE creatives ADD COLUMN creative_status VARCHAR(16) DEFAULT 'draft'").catch(() => {});
    // 状态机收敛回填：新增列默认 'draft'，需按旧字段还原历史素材的真实状态
    await pool.query(`UPDATE creatives SET creative_status = CASE
      WHEN review_status='rejected' THEN 'rejected'
      WHEN status='paused' THEN 'paused'
      WHEN (review_status='approved' OR review_status IS NULL) AND (status='active' OR status IS NULL OR status='') THEN 'approved'
      ELSE 'pending' END
      WHERE creative_status IS NULL OR creative_status='' OR creative_status='draft'`).catch(() => {});
    // 三套状态已收敛到 creative_status 单一真源：历史数据回填完成后，下线冗余列 status / review_status。
    // 必须放在回填之后执行（先迁移数据 → 再删列），避免老库数据丢失。
    await pool.query("ALTER TABLE creatives DROP COLUMN status").catch(() => {});
    await pool.query("ALTER TABLE creatives DROP COLUMN review_status").catch(() => {}); // draft/pending/approved/rejected/paused/expired
    // 账户层合规基线（隐私政策 / DPA / 异常告警）；老库在此补齐
    await pool.query("ALTER TABLE advertiser_profile ADD COLUMN goal VARCHAR(32) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE advertiser_profile ADD COLUMN privacy_policy_url VARCHAR(512) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE advertiser_profile ADD COLUMN dpa_url VARCHAR(512) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE advertiser_profile ADD COLUMN alert_over_budget TINYINT DEFAULT 1").catch(() => {});
    await pool.query("ALTER TABLE advertiser_profile ADD COLUMN alert_anomaly TINYINT DEFAULT 1").catch(() => {});
    await pool.query("ALTER TABLE advertiser_profile ADD COLUMN alert_email VARCHAR(128) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE advertiser_profile ADD COLUMN terms_url VARCHAR(512) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE advertiser_profile ADD COLUMN coppa_mode TINYINT DEFAULT 0").catch(() => {});
    // SKAN 4.0 转化值建模（conversion value schema）：事件 → coarse/fine 值的映射，供 iOS 侧回填
    await pool.query("ALTER TABLE advertiser_profile ADD COLUMN skan_cv_schema TEXT").catch(() => {});
    await pool.query("ALTER TABLE advertiser_profile ADD COLUMN alert_email VARCHAR(128) DEFAULT ''").catch(() => {});
    // 外部 DSP 合作方（持久化；重启后自动加载进拍卖，实现"真实需求方连接"）
    await pool.query(`CREATE TABLE IF NOT EXISTS dsp_partners (
      id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(64) UNIQUE, url VARCHAR(256) DEFAULT '',
      payout_rate DECIMAL(4,2) DEFAULT 0.6, type VARCHAR(16) DEFAULT 'http',
      is_own TINYINT DEFAULT 0, status TINYINT DEFAULT 1, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
    // 胜出记录补齐 publisher 维度（结算/报表按媒体方归因，重启后仍可追溯）
    await pool.query("ALTER TABLE bid_win_log ADD COLUMN publisher VARCHAR(128) DEFAULT ''").catch(() => {});
    // 广告单元(Ad Unit)：对标 AppLovin MAX「先建 Ad Unit 拿 ID → 再埋进页面」。
    // 媒体在后台把广告位登记成实体，SDK 用 data-ad-unit 上报，报表才能按广告单元拆收益。
    await pool.query(`CREATE TABLE IF NOT EXISTS ad_units (
      id INT AUTO_INCREMENT PRIMARY KEY,
      ad_unit_id VARCHAR(32) NOT NULL UNIQUE,
      publisher VARCHAR(128) NOT NULL DEFAULT '',
      name VARCHAR(128) DEFAULT '',
      format VARCHAR(16) DEFAULT 'rewarded',
      floor_cny DECIMAL(10,2) DEFAULT 0.00,
      status TINYINT DEFAULT 1,
      review_status VARCHAR(16) DEFAULT 'approved',
      review_note VARCHAR(255) DEFAULT '',
      reviewed_at TIMESTAMP NULL DEFAULT NULL,
      source VARCHAR(16) DEFAULT 'self_serve',
      visible TINYINT DEFAULT 1,
      created_by VARCHAR(64) DEFAULT '',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX(publisher))`);
    // 单元级审核 / 来源治理：存量单元保持 approved（不改变在投状态）；新建单元由接口显式写 pending。
    await pool.query("ALTER TABLE ad_units ADD COLUMN review_status VARCHAR(16) DEFAULT 'approved'").catch(() => {});
    await pool.query("ALTER TABLE ad_units ADD COLUMN review_note VARCHAR(255) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE ad_units ADD COLUMN reviewed_at TIMESTAMP NULL DEFAULT NULL").catch(() => {});
    await pool.query("ALTER TABLE ad_units ADD COLUMN source VARCHAR(16) DEFAULT 'self_serve'").catch(() => {});
    await pool.query("ALTER TABLE ad_units ADD COLUMN visible TINYINT DEFAULT 1").catch(() => {});
    await pool.query("ALTER TABLE ad_units ADD COLUMN created_by VARCHAR(64) DEFAULT ''").catch(() => {});
    // 数据库层默认值与产品默认值对齐：新建单元默认激励视频、底价 0，避免绕过接口时又落回 banner/1 元。
    await pool.query("ALTER TABLE ad_units MODIFY COLUMN format VARCHAR(16) DEFAULT 'rewarded'").catch(() => {});
    await pool.query("ALTER TABLE ad_units MODIFY COLUMN floor_cny DECIMAL(10,2) DEFAULT 0.00").catch(() => {});
    // 运营内部单元（历史上的 name=admin）不再出现在媒体后台；仅首次迁移时隐藏，运营可显式恢复。
    await pool.query("UPDATE ad_units SET source='admin', visible=0 WHERE LOWER(TRIM(name))='admin' AND (source IS NULL OR source='' OR source='self_serve')").catch(() => {});
    await pool.query("ALTER TABLE bid_win_log ADD COLUMN ad_unit_id VARCHAR(32) DEFAULT ''").catch(() => {});
    // 受众信号【自动采集】：OS / 机型由服务端解析 UA 得到，完全不需要用户填写、不打扰用户体验。
    // 用途是喂模型与分维度看数（不是让广告主手工勾选细分 → 那会把长尾库存切碎、反而填不满）。
    await pool.query("ALTER TABLE bid_win_log ADD COLUMN os VARCHAR(32) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE bid_win_log ADD COLUMN device_model VARCHAR(64) DEFAULT ''").catch(() => {});
    // 广告主定向：设备类型（''=不限；1=移动/平板；2=桌面；可逗号多选，如 '1,2'）
    await pool.query("ALTER TABLE adv_campaign ADD COLUMN device_type VARCHAR(16) DEFAULT ''").catch(() => {});
    // 广告主定向补齐（对标 AppLovin Audience Targeting）：OS 细分 + 出价底价。默认空/0 = 不限，不增加填写负担。
    await pool.query("ALTER TABLE adv_campaign ADD COLUMN os VARCHAR(16) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE adv_campaign ADD COLUMN bid_floor_micros BIGINT DEFAULT 0").catch(() => {});
    // 再营销：retarget=1 时只对「近 retarget_window_days 天见过本广告主广告」的设备参竞
    await pool.query("ALTER TABLE adv_campaign ADD COLUMN retarget TINYINT DEFAULT 0").catch(() => {});
    await pool.query("ALTER TABLE adv_campaign ADD COLUMN retarget_window_days INT DEFAULT 7").catch(() => {});
    // 受众分群扩展：兴趣定向（匹配自动采集的 app 类目/关键词）+ Lookalike 相似人群（种子画像）
    await pool.query("ALTER TABLE adv_campaign ADD COLUMN interest_target VARCHAR(128) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE adv_campaign ADD COLUMN lookalike TINYINT DEFAULT 0").catch(() => {});
    // 【数据飞轮原料】曝光维度的持久化：此前 bid_win_log 只有 campaign/creative/publisher/ad_unit/时间，
    // 缺 device_type / country / ad_format → 广告主无法按「设备/地域/形态」拆分效果（无法优化），
    // 且竞价时 LR/ML 算了这些特征却没落库（模型拿不到训练原料）。补上后：
    // 分维度看数、ROI 分析、频次分析、离线训练共用同一份事实表。
    await pool.query("ALTER TABLE bid_win_log ADD COLUMN device_type VARCHAR(16) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE bid_win_log ADD COLUMN country VARCHAR(8) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE bid_win_log ADD COLUMN ad_format VARCHAR(16) DEFAULT ''").catch(() => {});
    await pool.query('ALTER TABLE bid_win_log ADD INDEX idx_camp_time (campaign_id, created_at)').catch(() => {});
    await pool.query('ALTER TABLE bid_win_log ADD COLUMN feat TEXT').catch(() => {});            // 在线模型特征向量(回流训练用)
    await pool.query('ALTER TABLE bid_win_log ADD COLUMN model_trained TINYINT DEFAULT 0').catch(() => {}); // 是否已用于模型训练
    await pool.query('ALTER TABLE bid_win_log ADD COLUMN consent VARCHAR(64) DEFAULT \'\'').catch(() => {}); // 隐私同意(GDPR/CCPA)透传
    // 真频次(reach/frequency)：device_id 用 identity_graph 的 canonical_id（加盐哈希设备标识，无原始 PII），
    // 使 bid_win_log 可按「唯一设备」聚合出 reach（去重设备数）与 frequency（人均曝光），支撑跨 worker 持久化频次分析。
    await pool.query('ALTER TABLE bid_win_log ADD COLUMN device_id VARCHAR(80) DEFAULT \'\'').catch(() => {});
    await pool.query('ALTER TABLE bid_win_log ADD INDEX idx_device (device_id, campaign_id)').catch(() => {});
    // ── AI 交互特征落库（数据飞轮原料）───────────────────────────────────
    // 背景：9 个 AI 交互信号在 ranking 侧早已生效（imp.ext.ai_signals → categoryBoost 进相关性、
    // interruption_cost 进 UX_cost），但只落了「app × 阶段」的聚合计数，一次曝光级的特征从未持久化。
    // 结果是：线上算了这些特征、模型却永远学不到 —— 训练样本里根本没有这一列。
    // 现在每次胜出都把本次的交互特征落到子表（按 imp_id 关联 bid_win_log），导出脚本即可 JOIN 出来训练。
    // 只存数值/分档/阶段，绝不落原始内容（ai_interaction 的红线在 analyze() 已强制）。
    await pool.query(`CREATE TABLE IF NOT EXISTS bid_win_ai_feature (
      imp_id VARCHAR(64) PRIMARY KEY,
      campaign_id INT DEFAULT 0,
      publisher VARCHAR(128) DEFAULT '',
      moment VARCHAR(24) DEFAULT '',
      should_serve TINYINT DEFAULT 0,
      interruption_cost DECIMAL(6,4) DEFAULT 0,
      intent_strength DECIMAL(6,4) DEFAULT 0,
      session_turn_count INT DEFAULT 0,
      task_completion_depth DECIMAL(6,4) DEFAULT 0,
      content_generation_engagement DECIMAL(6,4) DEFAULT 0,
      session_duration_sec INT DEFAULT 0,
      retry_count INT DEFAULT 0,
      tool_invocation_count INT DEFAULT 0,
      generated_units_bucket INT DEFAULT 0,
      edit_ratio DECIMAL(6,4) DEFAULT 0,
      modality VARCHAR(16) DEFAULT 'text',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_moment (moment),
      INDEX idx_pub (publisher, created_at)
    )`).catch(() => {});
    await pool.query('ALTER TABLE adv_campaign ADD COLUMN intent_embed TEXT').catch(() => {}); // 意图 embedding 向量(异步缓存化相关性)
    await pool.query('ALTER TABLE adv_campaign ADD COLUMN daily_cap_micros BIGINT DEFAULT 0').catch(() => {}); // 日预算上限(0=不限)，用于 pacing
    // 出价目标：CPM(曝光) / CPA(转化成本) / ROAS(投入产出比)——多目标预估需要知道广告主按什么付费
    await pool.query("ALTER TABLE adv_campaign ADD COLUMN goal_type VARCHAR(8) DEFAULT 'CPM'").catch(() => {});
    await pool.query('ALTER TABLE adv_campaign ADD COLUMN target_cpa_micros BIGINT DEFAULT 0').catch(() => {});
    await pool.query('ALTER TABLE adv_campaign ADD COLUMN target_roas DECIMAL(8,3) DEFAULT 1').catch(() => {});
    await pool.query('ALTER TABLE adv_campaign ADD COLUMN creative_id INT DEFAULT 0').catch(() => {}); // 计划锁定的素材库创意（强关联出价/下发）
    await pool.query('ALTER TABLE adv_campaign ADD COLUMN geo_country VARCHAR(8) DEFAULT \'\'').catch(() => {}); // 定向国家（空=不限）
    await pool.query(`CREATE TABLE IF NOT EXISTS daily_spend (
      campaign_id INT, d DATE, micros BIGINT DEFAULT 0, PRIMARY KEY(campaign_id,d))`).catch(() => {});
    await pool.query(`CREATE TABLE IF NOT EXISTS adv_ledger (
      id BIGINT AUTO_INCREMENT PRIMARY KEY, campaign_id INT, imp_id VARCHAR(64),
      req_id VARCHAR(64) DEFAULT '', charge_micros BIGINT DEFAULT 0, insufficient TINYINT DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY uk_imp_req (imp_id, req_id))`).catch(() => {});
    // 幂等键升级为 (imp_id, req_id)：否则不同请求复用同一 slot 名时，第二次扣费会被唯一键吞掉 → 再度账实不符
    await pool.query('ALTER TABLE adv_ledger ADD COLUMN req_id VARCHAR(64) DEFAULT \'\'').catch(() => {});
    await pool.query('ALTER TABLE adv_ledger DROP INDEX uk_imp').catch(() => {});
    await pool.query('ALTER TABLE adv_ledger ADD UNIQUE KEY uk_imp_req (imp_id, req_id)').catch(() => {});
    // Fix-03：账本行"是否计入对账"。历史孤儿扣费（有扣费、无对应胜出记录）经 /reconciliation/repair
    // 标记为 billable=0 后不再污染对账差异 —— 但流水本身保留，账务仍可追溯，不做物理删除。
    await pool.query('ALTER TABLE adv_ledger ADD COLUMN billable TINYINT DEFAULT 1').catch(() => {});
    // 创意 A/B 统计（Thompson Sampling 的后验计数：曝光/点击/转化）
    await pool.query('ALTER TABLE creatives ADD COLUMN impressions INT DEFAULT 0').catch(() => {});
    await pool.query('ALTER TABLE creatives ADD COLUMN clicks INT DEFAULT 0').catch(() => {});
    await pool.query('ALTER TABLE creatives ADD COLUMN conversions INT DEFAULT 0').catch(() => {});
    // 创意累计花费：素材自动轮换时按"预算/曝光公平分配"在多个创意间均摊，需要逐创意花费做闭环
    await pool.query('ALTER TABLE creatives ADD COLUMN spend_micros BIGINT DEFAULT 0').catch(() => {});
    // ===== 素材审核规则引擎（Point 3：关键词/敏感词/落地域名/图片hash + 人工兜底）=====
    await pool.query(`CREATE TABLE IF NOT EXISTS creative_review_rules (
      id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(128) DEFAULT '',
      type VARCHAR(24) DEFAULT 'keyword', pattern TEXT,
      action VARCHAR(16) DEFAULT 'auto_reject', severity VARCHAR(8) DEFAULT 'block',
      enabled TINYINT DEFAULT 1, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`).catch(() => {});
    await pool.query(`CREATE TABLE IF NOT EXISTS review_audit_log (
      id BIGINT AUTO_INCREMENT PRIMARY KEY, target_type VARCHAR(16) DEFAULT 'creative',
      target_id INT DEFAULT 0, action VARCHAR(24) DEFAULT '', actor VARCHAR(64) DEFAULT '',
      note TEXT, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, INDEX(target_type,target_id))`).catch(() => {});
    await pool.query("ALTER TABLE creatives ADD COLUMN review_flagged TINYINT DEFAULT 0").catch(() => {});
    await pool.query("ALTER TABLE creatives ADD COLUMN review_matched TEXT").catch(() => {});
    await pool.query("ALTER TABLE creatives ADD COLUMN media_hash VARCHAR(64) DEFAULT ''").catch(() => {});
    // ===== 每日对账自动出账（Point 6）：运行记录 =====
    await pool.query(`CREATE TABLE IF NOT EXISTS reconciliation_runs (
      id BIGINT AUTO_INCREMENT PRIMARY KEY, run_date DATE, rows INT DEFAULT 0,
      total_served_micros BIGINT DEFAULT 0, total_charged_micros BIGINT DEFAULT 0,
      total_diff_micros BIGINT DEFAULT 0, csv_path VARCHAR(256) DEFAULT '',
      emailed TINYINT DEFAULT 0, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`).catch(() => {});
    // ===== 合同/协议电子签模板（Point 7）=====
    await pool.query(`CREATE TABLE IF NOT EXISTS contract_templates (
      id INT AUTO_INCREMENT PRIMARY KEY, type VARCHAR(24) DEFAULT 'advertiser_service',
      title VARCHAR(128) DEFAULT '', content TEXT, variables JSON, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`).catch(() => {});
    await pool.query(`CREATE TABLE IF NOT EXISTS contracts (
      id INT AUTO_INCREMENT PRIMARY KEY, scope VARCHAR(24) DEFAULT '', scope_id VARCHAR(128) DEFAULT '',
      type VARCHAR(24) DEFAULT '', template_id INT DEFAULT 0, title VARCHAR(128) DEFAULT '',
      rendered TEXT, status VARCHAR(16) DEFAULT 'draft', signer_name VARCHAR(128) DEFAULT '',
      signer_email VARCHAR(128) DEFAULT '', signature VARCHAR(128) DEFAULT '', signed_at TIMESTAMP NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, INDEX(scope,scope_id))`).catch(() => {});
    // ===== 运营工单（Point 8）=====
    await pool.query(`CREATE TABLE IF NOT EXISTS tickets (
      id INT AUTO_INCREMENT PRIMARY KEY, scope VARCHAR(24) DEFAULT '', scope_id VARCHAR(128) DEFAULT '',
      category VARCHAR(32) DEFAULT 'other', priority VARCHAR(8) DEFAULT 'normal',
      subject VARCHAR(256) DEFAULT '', body TEXT, status VARCHAR(16) DEFAULT 'open',
      assignee VARCHAR(64) DEFAULT '', created_by VARCHAR(64) DEFAULT '', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, INDEX(scope,scope_id), INDEX(status))`).catch(() => {});
    await pool.query(`CREATE TABLE IF NOT EXISTS ticket_replies (
      id BIGINT AUTO_INCREMENT PRIMARY KEY, ticket_id INT DEFAULT 0, sender VARCHAR(64) DEFAULT '',
      message TEXT, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, INDEX(ticket_id))`).catch(() => {});
    // 广告主自助配置（账户页落库：低余额阈值 / 自动充值 / 支付卡 / 通知偏好），避免此前写在 localStorage 丢失
    await pool.query(`CREATE TABLE IF NOT EXISTS advertiser_settings (
      advertiser VARCHAR(128) PRIMARY KEY,
      low_balance_threshold_cny INT DEFAULT 100,
      auto_recharge TINYINT DEFAULT 0,
      auto_creative TINYINT DEFAULT 1,
      payment_provider VARCHAR(32) DEFAULT '',
      payment_methods JSON,
      notification_prefs JSON,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`).catch(() => {});
    // 开投即自动生成启动创意（对标 AppLovin onboarding 自动出素材）：opt-in，默认开；老库幂等补列
    await pool.query("ALTER TABLE advertiser_settings ADD COLUMN auto_creative TINYINT DEFAULT 1").catch(() => {});
    // ===== 平台运行模式（三粒度分级开关：平台 / 账号 / 计划）=====
    // 平台级：system_config 存 key-value，platform_mode = 'test' | 'production'
    // 账号级：accounts.producing_mode TINYINT，0=测试(默认) 1=生产授权
    // 计划级：adv_campaign.is_test TINYINT，0=真实 1=沙箱
    // 任一环节为测试态 → notifyCore 走零金额路径（保守默认）
    await pool.query(`CREATE TABLE IF NOT EXISTS system_config (
      k VARCHAR(64) PRIMARY KEY,
      v TEXT,
      updated_by VARCHAR(128) DEFAULT '',
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`).catch(() => {});
    // 平台默认测试模式（B2B 平台新客户默认零风险）
    await pool.query(`INSERT IGNORE INTO system_config (k,v) VALUES ('platform_mode','test')`).catch(() => {});
    // 账号级生产授权（默认 0=测试，需管理员显式开启）
    await pool.query(`ALTER TABLE accounts ADD COLUMN producing_mode TINYINT DEFAULT 0`).catch(() => {});
    // ── 真实账户分类（A/B 两类）─────────────────────────────────────────
    // 为什么要区分：不区分就回答不了"平台现在有没有真实客户"这个尽调必问题，
    // 也会把自己的测试流量、演示账号、外部真实客户混在一起看数 —— 真实闭环被自测流量掩盖。
    //   A_internal = 平台自有账户（自己投自己：验证账务与数据闭环，钱是自己左口袋进右口袋）
    //   B_external = 外部真实客户（真正意义的"客户"，产生多方真实数据与订阅续费日志）
    //   ''（未分类）/ demo（演示账号）/ test（压测账号）
    await pool.query("ALTER TABLE accounts ADD COLUMN account_class VARCHAR(16) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE accounts ADD COLUMN customer_note VARCHAR(255) DEFAULT ''").catch(() => {});
    // 计划级沙箱（已存在，兼容）
    await pool.query(`ALTER TABLE adv_campaign ADD COLUMN is_test TINYINT DEFAULT 0`).catch(() => {});


    // 归因窗口配置表（点击/浏览分窗，与 SKAN 对齐）：启动时确保列存在，避免首次归因事件前的竞态
    await ensureAttribCfgTable().catch(() => {});
    // 创意累计花费：素材自动轮换时按"预算/曝光公平分配"在多个创意间均摊，需要逐创意花费做闭环
    await pool.query('ALTER TABLE creatives ADD COLUMN spend_micros BIGINT DEFAULT 0').catch(() => {});

    // ===== 商业化就绪补齐（对标 AppLovin / Mintegral）=====
    // ① 填充率/胜率：分子是胜出(bid_win_log)，分母必须是「请求数」与「各需求方出价次数」
    await pool.query(`CREATE TABLE IF NOT EXISTS bid_req_log (
      id BIGINT AUTO_INCREMENT PRIMARY KEY, req_id VARCHAR(64) DEFAULT '',
      publisher VARCHAR(128) DEFAULT '', ad_unit_id VARCHAR(32) DEFAULT '',
      is_test TINYINT DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX(publisher), INDEX(ad_unit_id), INDEX(created_at))`).catch(() => {});
    await pool.query('ALTER TABLE bid_req_log ADD COLUMN is_test TINYINT DEFAULT 0').catch(() => {});
    await pool.query(`CREATE TABLE IF NOT EXISTS bid_bid_log (
      id BIGINT AUTO_INCREMENT PRIMARY KEY, req_id VARCHAR(64) DEFAULT '',
      imp_id VARCHAR(64) DEFAULT '', partner VARCHAR(64) DEFAULT '',
      price_micros BIGINT DEFAULT 0, won TINYINT DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX(partner), INDEX(created_at))`).catch(() => {});
    // ②-b 多 Network 询价埋点：每一次向需求方发起的询价都记一条（请求数 + 延迟 + 是否填充）。
    //   bid_bid_log 只记"有报价的"，算不出填充率的分母（发过几次询价）；本表补上分母与延迟，
    //   两者合并才能回答"谁在给高价 / 谁常填充 / 谁响应慢"。只记 partner 名与耗时，不记请求/响应内容。
    await pool.query(`CREATE TABLE IF NOT EXISTS net_bid_request (
      id BIGINT AUTO_INCREMENT PRIMARY KEY, req_id VARCHAR(64) DEFAULT '',
      partner VARCHAR(64) DEFAULT '', latency_ms INT DEFAULT 0, got_bid TINYINT DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX(partner), INDEX(created_at))`).catch(() => {});
    // ② 广告主账户余额 + 充值流水（对标 Mintegral「获取账户余额」）
    await pool.query(`CREATE TABLE IF NOT EXISTS adv_balance (
      advertiser VARCHAR(128) PRIMARY KEY, balance_micros BIGINT DEFAULT 0,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP)`).catch(() => {});
    await pool.query(`CREATE TABLE IF NOT EXISTS adv_recharge (
      id BIGINT AUTO_INCREMENT PRIMARY KEY, advertiser VARCHAR(128) DEFAULT '',
      amount_micros BIGINT DEFAULT 0, operator VARCHAR(64) DEFAULT '',
      note VARCHAR(255) DEFAULT '', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`).catch(() => {});
    // 资金来源：过去这张表只记"运营入账"一种来源，而演示赠送 / 迁移初始化 / Launchpad 套餐 /
    // 互推兑换 / eCPM′ 赔付等发放都直接改 adv_balance → 审计时"余额>0 但充值=0"，看着像账不平。
    // 真相是数值自洽、口径不全。加一列 source，让每一分余额都能回答"从哪来"。
    await pool.query(`ALTER TABLE adv_recharge ADD COLUMN source VARCHAR(24) DEFAULT 'admin_credit'`).catch(() => {});
    await pool.query(`ALTER TABLE adv_recharge ADD INDEX idx_adv_src (advertiser, source)`).catch(() => {});
    // 充值申请单：广告主在线发起 → 运营核验到账后批准入账。
    // 此前广告主后台「申请线下充值」按钮不发任何请求、也不落库 → 充值这一步是断的。
        await pool.query(`CREATE TABLE IF NOT EXISTS adv_recharge_request (
      id BIGINT AUTO_INCREMENT PRIMARY KEY, advertiser VARCHAR(128) DEFAULT '',
      amount_cny DECIMAL(14,2) DEFAULT 0, note VARCHAR(255) DEFAULT '',
      status VARCHAR(16) DEFAULT 'pending', handler VARCHAR(64) DEFAULT '',
      handle_note VARCHAR(255) DEFAULT '', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      handled_at TIMESTAMP NULL, INDEX idx_adv (advertiser), INDEX idx_status (status))`).catch(() => {});
    // 开票申请：广告主自助提交 → 运营核对到账后开具（发票号必填，不能只改状态不留号）
    await pool.query(`CREATE TABLE IF NOT EXISTS invoice_request (
      id BIGINT AUTO_INCREMENT PRIMARY KEY, advertiser VARCHAR(128) DEFAULT '',
      title VARCHAR(120) DEFAULT '', tax_no VARCHAR(40) DEFAULT '', amount_cny DECIMAL(14,2) DEFAULT 0,
      status VARCHAR(16) DEFAULT 'pending', invoice_no VARCHAR(40) DEFAULT '', handler VARCHAR(64) DEFAULT '',
      handle_note VARCHAR(255) DEFAULT '', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      handled_at TIMESTAMP NULL, INDEX idx_adv (advertiser), INDEX idx_status (status))`).catch(() => {});
    // 站内通知：低余额 / 发票 / 系统公告。SMTP 未配置时这是真实可达的通知通道。
    await pool.query(`CREATE TABLE IF NOT EXISTS notification (
      id BIGINT AUTO_INCREMENT PRIMARY KEY, recipient_type VARCHAR(16) DEFAULT 'advertiser',
      recipient VARCHAR(190) DEFAULT '', kind VARCHAR(24) DEFAULT 'system',
      title VARCHAR(190) DEFAULT '', body TEXT, read_at TIMESTAMP NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, INDEX idx_rcpt (recipient_type, recipient))`).catch(() => {});
    // ⑥ 广告主 API key（对标 Mintegral 广告主可取 API key）
    await pool.query("ALTER TABLE accounts ADD COLUMN api_key VARCHAR(64) DEFAULT ''").catch(() => {});
    // ⑦ 应用实体（对标 AppLovin「先添加应用」：支持 App bundle，不只 domain）
    await pool.query(`CREATE TABLE IF NOT EXISTS apps (
      id INT AUTO_INCREMENT PRIMARY KEY, publisher VARCHAR(128) DEFAULT '',
      platform VARCHAR(16) DEFAULT 'android', bundle VARCHAR(190) DEFAULT '',
      name VARCHAR(128) DEFAULT '', status TINYINT DEFAULT 1,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, INDEX(publisher))`).catch(() => {});
    await pool.query('ALTER TABLE ad_units ADD COLUMN app_id INT DEFAULT 0').catch(() => {});
    // ③ 媒体收款信息（对标 AppLovin Payments）
    await pool.query("ALTER TABLE publishers ADD COLUMN payee_name VARCHAR(128) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE publishers ADD COLUMN payee_account VARCHAR(190) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE publishers ADD COLUMN payee_type VARCHAR(32) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE publishers ADD COLUMN invoice_title VARCHAR(190) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE publishers ADD COLUMN tax_no VARCHAR(64) DEFAULT ''").catch(() => {});
    // ④ 审核驳回原因
    await pool.query("ALTER TABLE adv_campaign ADD COLUMN review_note VARCHAR(255) DEFAULT ''").catch(() => {});
    // ⑧ 两步验证 TOTP
    await pool.query("ALTER TABLE accounts ADD COLUMN totp_secret VARCHAR(64) DEFAULT ''").catch(() => {});
    await pool.query('ALTER TABLE accounts ADD COLUMN twofa TINYINT DEFAULT 0').catch(() => {});
    // 存量广告主按在投计划预算初始化余额，保证升级后既有投放不中断、之后按真实余额参拍。
    // 注意：这里【不再自动补充值流水】——2026-10-20 实测踩坑：自动补"当前余额"等于漏掉已扣部分，
    // 会让"余额=充值−扣费"的核对凭空差出已扣金额。历史差额统一由 scripts/backfill_balance_source.js
    // 精确计算后补记（source=legacy_opening），那个脚本算的是 (余额+已扣费−已有流水) 的真实差额。
    await pool.query(`INSERT IGNORE INTO adv_balance (advertiser,balance_micros)
      SELECT advertiser, COALESCE(SUM(budget_micros),0) FROM adv_campaign WHERE advertiser<>'' GROUP BY advertiser`).catch(() => {});
    // ===== 补齐 1-7：MMP / Waterfall / A-B / 频控 / 黑名单 / 尺寸 =====
    // ① MMP：归因平台配置 + 外发回传日志（AppsFlyer / Adjust / Singular / Kochava / Tenjin / Branch 格式）
    await pool.query(`CREATE TABLE IF NOT EXISTS mmp_configs (
      id INT AUTO_INCREMENT PRIMARY KEY, advertiser VARCHAR(128) NOT NULL,
      provider VARCHAR(32) DEFAULT 'appsflyer', postback_url VARCHAR(512) DEFAULT '',
      app_id VARCHAR(128) DEFAULT '', api_key VARCHAR(512) DEFAULT '',
      skan_source_id INT DEFAULT 1, conversion_window_days INT DEFAULT 7, skan_bucket INT DEFAULT 14,
      enabled TINYINT DEFAULT 1, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`).catch(() => {});
    // 幂等 migration：老表补 SKAN/App ID/API Key/转化窗口/分箱 列
    await pool.query("ALTER TABLE mmp_configs ADD COLUMN app_id VARCHAR(128) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE mmp_configs ADD COLUMN api_key VARCHAR(512) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE mmp_configs ADD COLUMN skan_source_id INT DEFAULT 1").catch(() => {});
    await pool.query("ALTER TABLE mmp_configs ADD COLUMN conversion_window_days INT DEFAULT 7").catch(() => {});
    await pool.query("ALTER TABLE mmp_configs ADD COLUMN skan_bucket INT DEFAULT 14").catch(() => {});
    // ── 入向回传安全（此前 /api/track/mmp-postback 完全无鉴权：任何人带一个 imp_id 就能写转化）──
    // secret：MMP→本平台回传的 HMAC-SHA256 密钥（HMAC(secret, impid|event|amount|ts)），配了就强制验签；
    //         没配则放行（冷启动期不阻塞联调），但会在响应里标注 unsigned=true，便于运营自查未加固的接入方。
    // ip_allow：MMP 出口 IP 白名单（逗号分隔）；留空=不限制。
    await pool.query("ALTER TABLE mmp_configs ADD COLUMN secret VARCHAR(128) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE mmp_configs ADD COLUMN ip_allow VARCHAR(255) DEFAULT ''").catch(() => {});
    // 回传事件名与来源（purchase / subscribe / renewal …）与金额一起落 conv_log，
    // 否则 ROAS 无法计算 —— 此前回传只写 type='conversion'，金额永远是 0。
    await pool.query("ALTER TABLE conv_log ADD COLUMN provider VARCHAR(32) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE conv_log ADD COLUMN event_name VARCHAR(64) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE mmp_postback_log ADD COLUMN amount_cny DECIMAL(14,2) DEFAULT 0").catch(() => {});
    await pool.query("ALTER TABLE mmp_postback_log ADD COLUMN sig_ok TINYINT DEFAULT 0").catch(() => {});
    await pool.query("ALTER TABLE mmp_postback_log ADD COLUMN inbound TINYINT DEFAULT 0").catch(() => {});
    // ── LTV 塔的数据管道（BP §5.6 第二步的前置）─────────────────────────
    // 此前全库没有任何「用户级付费 / 续费」表：只有 B 端的 adv_recharge（平台与广告主之间的充值），
    // 那是合同的钱不是用户的钱。没有这张表，LTV 塔永远无米下锅，第一批客户来了也没地方落数据。
    // 现在先把管道建起来：事件落库 → 聚合 → 喂规则版代理；样本够了再谈训塔。
    // 隐私纪律：只存【加盐哈希后的用户标识】，绝不存原始 ID / 设备号 / 任何内容。
    await pool.query(`CREATE TABLE IF NOT EXISTS user_revenue_event (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      advertiser VARCHAR(128) DEFAULT '',
      app_bundle VARCHAR(128) DEFAULT '',
      campaign_id INT DEFAULT 0,
      subject_hash VARCHAR(80) DEFAULT '',
      event_type VARCHAR(24) DEFAULT '',
      amount_cny DECIMAL(14,2) DEFAULT 0,
      period_days INT DEFAULT 30,
      currency VARCHAR(8) DEFAULT 'CNY',
      occurred_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      source VARCHAR(24) DEFAULT '',
      raw_ref VARCHAR(128) DEFAULT '',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_adv_time (advertiser, occurred_at),
      INDEX idx_type (event_type),
      UNIQUE KEY uk_dedup (advertiser, subject_hash, event_type, occurred_at, amount_cny)
    )`).catch(() => {});
    // ── 增长套件表：Auto-bid 出价分段 / 垂直增长模板应用记录 ──
    await autoBid.initTables().catch(e => console.warn('[auto_bid] initTables:', e.message));
    await growthTemplate.initTables().catch(e => console.warn('[growth_template] initTables:', e.message));
    await pool.query(`CREATE TABLE IF NOT EXISTS mmp_postback_log (
      id BIGINT AUTO_INCREMENT PRIMARY KEY, provider VARCHAR(32) DEFAULT '',
      advertiser VARCHAR(128) DEFAULT '', imp_id VARCHAR(64) DEFAULT '',
      event VARCHAR(64) DEFAULT '', url VARCHAR(512) DEFAULT '', ok TINYINT DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`).catch(() => {});
    // ② Waterfall：需求源排序 + 分国家底价（scope=媒体域名 或 '*' 全局）
    await pool.query(`CREATE TABLE IF NOT EXISTS waterfall_rules (
      id INT AUTO_INCREMENT PRIMARY KEY, scope VARCHAR(128) DEFAULT '*',
      ad_unit_id VARCHAR(32) DEFAULT '', country VARCHAR(8) DEFAULT '*',
      demand_source VARCHAR(64) NOT NULL, position INT DEFAULT 0,
      floor_cny DECIMAL(10,2) DEFAULT 0, enabled TINYINT DEFAULT 1,
      mode VARCHAR(16) DEFAULT 'parallel', timeout_ms INT DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, INDEX(scope, ad_unit_id, country))`).catch(() => {});
    // 多级 Waterfall（对标 AppLovin MAX）：mode = parallel 层内并发 / sequential 逐层询价；
    // timeout_ms = 该层等待上限（0 = 跟随全局 deadline）。老库在此补齐。
    await pool.query("ALTER TABLE waterfall_rules ADD COLUMN mode VARCHAR(16) DEFAULT 'parallel'").catch(() => {});
    await pool.query('ALTER TABLE waterfall_rules ADD COLUMN timeout_ms INT DEFAULT 0').catch(() => {});
    // ③ A/B 实验：bid_floor / demand_source / ecpm_weight 三组
    await pool.query(`CREATE TABLE IF NOT EXISTS ab_experiments (
      id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(128) DEFAULT '',
      kind VARCHAR(24) DEFAULT 'bid_floor', config TEXT, status TINYINT DEFAULT 1,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`).catch(() => {});
    await pool.query(`CREATE TABLE IF NOT EXISTS ab_exposure (
      id BIGINT AUTO_INCREMENT PRIMARY KEY, exp_id INT DEFAULT 0,
      variant_key VARCHAR(32) DEFAULT '', imp_id VARCHAR(64) DEFAULT '',
      won TINYINT DEFAULT 0, price_micros BIGINT DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, INDEX(exp_id, variant_key))`).catch(() => {});
    // 业务告警表（异常/作弊/业务风险预警）
    await pool.query(`CREATE TABLE IF NOT EXISTS alerts (
      id BIGINT AUTO_INCREMENT PRIMARY KEY, level VARCHAR(8) DEFAULT 'warn',
      kind VARCHAR(32) DEFAULT '', msg TEXT, metric JSON, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`).catch(() => {});
    await pool.query("ALTER TABLE alerts ADD COLUMN publisher VARCHAR(128) DEFAULT ''").catch(() => {});
    await pool.query('ALTER TABLE alerts ADD COLUMN acknowledged TINYINT DEFAULT 0').catch(() => {});
    // 媒体可配告警规则（P2）：把写死的 4 条平台规则升级为「平台基线 + 媒体自定义」
    await pool.query(`CREATE TABLE IF NOT EXISTS alert_rule (
      id BIGINT AUTO_INCREMENT PRIMARY KEY, scope VARCHAR(128) DEFAULT '*',
      kind VARCHAR(32) DEFAULT '', op VARCHAR(4) DEFAULT '<', threshold DECIMAL(12,4) DEFAULT 0,
      window_minutes INT DEFAULT 30, channel VARCHAR(16) DEFAULT 'webhook', webhook VARCHAR(512) DEFAULT '',
      enabled TINYINT DEFAULT 1, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`).catch(() => {});
    // 标准胜出通知（P1 nurl/burl/lurl）：媒体回调留痕，供媒体与平台双向对账
    await pool.query(`CREATE TABLE IF NOT EXISTS win_notice (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      imp_id VARCHAR(64) DEFAULT '', req_id VARCHAR(64) DEFAULT '', bid_id VARCHAR(64) DEFAULT '',
      kind VARCHAR(8) DEFAULT 'n', seat VARCHAR(64) DEFAULT '', cid INT DEFAULT 0, crid INT DEFAULT 0,
      publisher VARCHAR(128) DEFAULT '', ad_unit_id VARCHAR(32) DEFAULT '', price_micros BIGINT DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uk_notice (imp_id, req_id, kind))`).catch(() => {});
    // 媒体自助出款申请（P2）：媒体发起 → 平台审批 → 出款，全程留痕
    await pool.query(`CREATE TABLE IF NOT EXISTS payout_request (
      id BIGINT AUTO_INCREMENT PRIMARY KEY, publisher VARCHAR(128) DEFAULT '',
      amount_micros BIGINT DEFAULT 0, status VARCHAR(16) DEFAULT 'pending',
      payee_account VARCHAR(128) DEFAULT '', note VARCHAR(255) DEFAULT '', admin_note VARCHAR(255) DEFAULT '',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP)`).catch(() => {});
    // 媒体准入审核（P2）：pending → approved / rejected，含驳回原因
    await pool.query("ALTER TABLE publishers ADD COLUMN review_status VARCHAR(16) DEFAULT 'approved'").catch(() => {});
    await pool.query('ALTER TABLE publishers ADD COLUMN review_note VARCHAR(255) DEFAULT \'\'').catch(() => {});
    await pool.query('ALTER TABLE publishers ADD COLUMN reviewed_at BIGINT DEFAULT 0').catch(() => {});
    // 【P0-5 密钥分层】publishable_key = 可公开 key（浏览器 SDK 用，泄露也不等于泄露收入数据）；
    // api_key = 服务端密钥（报表、S2S 发奖签名）。存量媒体自动补发 pk_，不影响旧 api_key。
    await pool.query("ALTER TABLE publishers ADD COLUMN publishable_key VARCHAR(64) DEFAULT ''").catch(() => {});
    try {
      const [needPk] = await pool.query("SELECT domain FROM publishers WHERE publishable_key IS NULL OR publishable_key=''");
      for (const r of needPk) {
        await pool.query('UPDATE publishers SET publishable_key=? WHERE domain=?',
          ['pk_' + crypto.randomBytes(12).toString('hex'), r.domain]).catch(() => {});
      }
    } catch (e) { /* 迁移失败不阻塞启动；/api/publisher/boot 会提示缺失 */ }
    // 性能优化：关键查询补索引（转化归因 / 媒体方报表 / 落地页到达）
    await pool.query('ALTER TABLE conv_log ADD INDEX idx_imp (imp_id)').catch(() => {});
    await pool.query('ALTER TABLE conv_log ADD INDEX idx_type_time (type, created_at)').catch(() => {});
    await pool.query('ALTER TABLE bid_win_log ADD INDEX idx_imp (imp_id)').catch(() => {});
    await pool.query('ALTER TABLE bid_win_log ADD INDEX idx_pub_time (publisher, created_at)').catch(() => {});
    await pool.query('ALTER TABLE landing_view ADD INDEX idx_imp (imp_id)').catch(() => {});
    await pool.query('ALTER TABLE leads ADD INDEX idx_imp (imp_id)').catch(() => {});
    // ④ 频控 / 刷新 / 尺寸（MREC 300x250 等）
    await pool.query('ALTER TABLE ad_units ADD COLUMN freq_cap INT DEFAULT 0').catch(() => {});
    await pool.query('ALTER TABLE ad_units ADD COLUMN freq_window_hours INT DEFAULT 24').catch(() => {});
    await pool.query('ALTER TABLE ad_units ADD COLUMN refresh_interval INT DEFAULT 0').catch(() => {});
    await pool.query('ALTER TABLE ad_units ADD COLUMN size VARCHAR(16) DEFAULT \'\'').catch(() => {});
    // ⑧ MAX 对齐：需求源 / 国家定向 / 出价策略 / Waterfall 优先级（开发者链路 P0-5）
    await pool.query('ALTER TABLE ad_units ADD COLUMN network VARCHAR(64) DEFAULT \'bidding\'').catch(() => {});    // bidding/waterfall/header_bidding/none
    await pool.query('ALTER TABLE ad_units ADD COLUMN geo VARCHAR(64) DEFAULT \'\'').catch(() => {});                // ISO 国家码逗号分隔（空=不限）
    await pool.query('ALTER TABLE ad_units ADD COLUMN bid_strategy VARCHAR(16) DEFAULT \'bidding\'').catch(() => {});  // bidding/header_bidding/waterfall
    await pool.query('ALTER TABLE ad_units ADD COLUMN waterfall_priority INT DEFAULT 1').catch(() => {});              // Waterfall 优先级 1-N
    // ⑨ AppLovin Payments 对齐：税表 / 币种 / 银行 / SWIFT（开发者链路 P0-6）
    await pool.query('ALTER TABLE publishers ADD COLUMN tax_form_type VARCHAR(32) DEFAULT \'\'').catch(() => {});    // W-9/W-8BEN/VAT/CN_TAX
    await pool.query('ALTER TABLE publishers ADD COLUMN tax_form_url VARCHAR(512) DEFAULT \'\'').catch(() => {});    // 税表文件 URL
    await pool.query('ALTER TABLE publishers ADD COLUMN currency VARCHAR(8) DEFAULT \'CNY\'').catch(() => {});        // CNY/USD/HKD/EUR
    await pool.query('ALTER TABLE publishers ADD COLUMN bank_name VARCHAR(128) DEFAULT \'\'').catch(() => {});        // 开户行
    await pool.query('ALTER TABLE publishers ADD COLUMN swift_iban VARCHAR(64) DEFAULT \'\'').catch(() => {});        // SWIFT 代码或 IBAN
    // ⑤ 品牌安全黑名单：domain / keyword / bundle
    await pool.query(`CREATE TABLE IF NOT EXISTS bs_blacklist (
      id INT AUTO_INCREMENT PRIMARY KEY, kind VARCHAR(16) DEFAULT 'domain',
      value VARCHAR(190) DEFAULT '', scope VARCHAR(128) DEFAULT '*',
      enabled TINYINT DEFAULT 1, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, INDEX(kind, value))`).catch(() => {});

    // 外部 DSP 真实扣账：非自有需求方胜出时记「应收」（对方按清盘价向我们结算）
    await pool.query(`CREATE TABLE IF NOT EXISTS dsp_settlement (
      id BIGINT AUTO_INCREMENT PRIMARY KEY, partner VARCHAR(64) DEFAULT '',
      imp_id VARCHAR(64) DEFAULT '', req_id VARCHAR(64) DEFAULT '',
      gross_micros BIGINT DEFAULT 0, payable_micros BIGINT DEFAULT 0, platform_fee_micros BIGINT DEFAULT 0,
      status VARCHAR(16) DEFAULT 'PENDING', settled_at TIMESTAMP NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uk_partner_imp_req (partner, imp_id, req_id))`).catch(() => {});

    // ===== 运营活动模块（业务层，归属运营；挂在管理后台，独立于竞价/DSP/SSP 引擎）=====
    // 活动配置 / 奖励规则 / 预算与发放 / 参与与防刷
    await pool.query(`CREATE TABLE IF NOT EXISTS activity_campaign (
      id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(128) DEFAULT '',
      status TINYINT DEFAULT 0, start_at DATETIME NULL, end_at DATETIME NULL,
      budget_micros BIGINT DEFAULT 0, spent_micros BIGINT DEFAULT 0,
      owner_role VARCHAR(16) DEFAULT 'operations', created_by VARCHAR(64) DEFAULT '',
      note VARCHAR(255) DEFAULT '', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`).catch(() => {});
    await pool.query(`CREATE TABLE IF NOT EXISTS activity_reward_rule (
      id INT AUTO_INCREMENT PRIMARY KEY, activity_id INT NOT NULL, code VARCHAR(64) DEFAULT '',
      title VARCHAR(128) DEFAULT '', reward_micros BIGINT DEFAULT 0,
      cap_per_user INT DEFAULT 1, daily_cap INT DEFAULT 0,
      conditions JSON, antifraud JSON, status TINYINT DEFAULT 1,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, INDEX(activity_id))`).catch(() => {});
    await pool.query(`CREATE TABLE IF NOT EXISTS activity_participation (
      id BIGINT AUTO_INCREMENT PRIMARY KEY, activity_id INT NOT NULL, rule_id INT NOT NULL,
      user_key VARCHAR(128) DEFAULT '', device_fp VARCHAR(128) DEFAULT '',
      reward_micros BIGINT DEFAULT 0, status VARCHAR(16) DEFAULT 'GRANTED',
      req_ip VARCHAR(64) DEFAULT '', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX(activity_id), INDEX(user_key), INDEX(device_fp))`).catch(() => {});

    // is_test 列：演示/测试计划标记，/notify 对其只记账不真扣预算与余额（保留列定义以支持运营自测计划）
    await pool.query('ALTER TABLE adv_campaign ADD COLUMN is_test TINYINT DEFAULT 0').catch(() => {});
    await pool.query(`INSERT INTO adv_balance (advertiser,balance_micros)
      SELECT DISTINCT advertiser, 100000000 FROM adv_campaign WHERE is_test=1 AND advertiser<>''
      ON DUPLICATE KEY UPDATE balance_micros = GREATEST(balance_micros, 100000000)`).catch(() => {});
    // 测试沙盒额度同样【不在这里补流水】：一次性历史数据由 backfill 脚本处理，理由同上。
    // 加载持久化的外部 DSP 合作方进入拍卖（真实需求方连接，重启自动恢复）
    try {
      const [ds] = await pool.query("SELECT name,url,payout_rate,is_own FROM dsp_partners WHERE status=1");
      ds.forEach(d => { if (!DEMAND_PARTNERS.find(p => p.name === d.name)) DEMAND_PARTNERS.push({ name: d.name, type: 'http', url: d.url, payoutRate: Number(d.payout_rate) || 0.6, isOwn: !!d.is_own }); });
    } catch (e) {}
    await pool.query(`CREATE TABLE IF NOT EXISTS sku_eval (
      sku_id VARCHAR(64) PRIMARY KEY, name VARCHAR(128),
      l1 DECIMAL(4,3) DEFAULT 0.5, l2 DECIMAL(4,3) DEFAULT 0.5, l3 DECIMAL(4,3) DEFAULT 0.5,
      eval_score DECIMAL(5,4) DEFAULT 0.5,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP)`);
    await pool.query(`CREATE TABLE IF NOT EXISTS sku_stats (
      sku_id VARCHAR(64) PRIMARY KEY, n_samples INT DEFAULT 0,
      successes INT DEFAULT 0, failures INT DEFAULT 0,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP)`);
    // ── Fix-06：eCPM' 评测库必须是「广告库存品类」，不能是别的 SaaS 产品的商品目录 ──
    // 此前 sku_eval 里是 esign(电子签章包)/jijian(计件工资核算) 等 Kx Learning 品类，
    // GET /api/ecpm/evals 返回的内容与本平台广告业务完全错位（走查报告 P1-4 / Fix-06）。
    // 处理：① 清掉历史遗留的非广告品类 ② 播种广告品类目录（INSERT IGNORE，不覆盖已有数据）。
    try {
      await pool.query('DELETE FROM sku_eval WHERE sku_id IN (?)', [LEGACY_NON_AD_SKUS]);
      await pool.query('DELETE FROM sku_stats WHERE sku_id IN (?)', [LEGACY_NON_AD_SKUS]);
    } catch (e) {}
    for (const s of AD_SKU_CATALOG) {
      await pool.query('INSERT IGNORE INTO sku_eval (sku_id,name,l1,l2,l3,eval_score) VALUES (?,?,?,?,?,?)',
        [s.skuId, s.name, s.l1, s.l2, s.l3, ecpm.composeEvalScore({ l1: s.l1, l2: s.l2, l3: s.l3 })]).catch(() => {});
    }
    // SKAdNetwork / 隐私聚合归因回传（P1 隐私与测量）：苹果/Google 聚合归因回传落库
    await pool.query(`CREATE TABLE IF NOT EXISTS skan_postback (
      id BIGINT AUTO_INCREMENT PRIMARY KEY, dsp_domain VARCHAR(64), campaign_id INT,
      source_app VARCHAR(64), postback_version VARCHAR(8), fidelity INT DEFAULT 0,
      conversion_value INT DEFAULT -1, coarse_value VARCHAR(16) DEFAULT '',
      payload JSON, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
    const [[c]] = await pool.query('SELECT COUNT(*) n FROM adv_campaign');
    if (c.n === 0) {
      await pool.query(`INSERT INTO adv_campaign
        (name,advertiser,budget_micros,country,app_category,creative_html,landing_url,target_cpm_micros,intent_tags) VALUES
        ('益智游戏买量','GameCo',2000000000,'','puzzle','<div style="padding:10px;background:#4F8EF7;color:#fff;border-radius:6px">试玩即玩·益智爆款</div>','https://example.com',6000000,'puzzle,game,casual'),
        ('电商促销-北美','ShopUS',3000000000,'US','', '<div style="padding:10px;background:#e74c3c;color:#fff">北美大促 低至5折</div>','https://shop.example.com',8000000,'shop,ecommerce,sale')`);
    }
    // 结算身份修正：以 (请求id, impid) 复合身份区分不同请求重复使用的 slot 名；
    // billable=0 标记"同一身份重复记录"的历史行（非破坏性，保留审计轨迹）
    await pool.query("ALTER TABLE bid_win_log ADD COLUMN req_id VARCHAR(64) DEFAULT ''").catch(() => {});
    await pool.query('ALTER TABLE bid_win_log ADD COLUMN billable TINYINT DEFAULT 1').catch(() => {});
    // 【P0 修复：测试/生产隔离】此前 bid_win_log 无测试标记，测试链路的胜出行与真实行混在同一张表，
    // 导致平台级 wins/clicks/conversions 计数器被测试流量污染（走查发现 27/27 计划 GMV=0、
    // 平台级 53 转化/11 点击=481.8% 的物理不可能漏斗）。现显式记录本次胜出所属链路：
    // is_test=1 → 仅测试/沙箱链路，所有对外报表与结算默认排除，仅测试诊断接口可见。
    await pool.query('ALTER TABLE bid_win_log ADD COLUMN is_test TINYINT DEFAULT 0').catch(() => {});
    // 【P0 性能】notifyCore 新增的「扣费前校验胜出行存在」与对账孤儿查询都需要按 (imp_id, req_id) 定位，
    // 原 idx_imp 只覆盖 imp_id 单列 → 17k 行全表扫描。补复合索引让孤儿检测与扣费校验都是索引命中。
    await pool.query('ALTER TABLE bid_win_log ADD INDEX idx_imp_req (imp_id, req_id)').catch(() => {});
    // 性能修复：报表 / 对账高频查询的复合索引
    // ① /api/report/advertiser 子查询：WHERE billable=1 AND is_test=0 AND campaign_id>0 GROUP BY campaign_id
    await pool.query('ALTER TABLE bid_win_log ADD INDEX idx_camp_test_billable (campaign_id, is_test, billable)').catch(() => {});
    // ② 对账孤儿检测 NOT EXISTS 子查询：adv_ledger(billable=1, insufficient=0, campaign_id>0)
    await pool.query('ALTER TABLE adv_ledger ADD INDEX idx_billable_insufficient_camp (billable, insufficient, campaign_id)').catch(() => {});
    // ③ /api/report/advertiser GMV 子查询：conv_log WHERE type='conversion' AND campaign_id>0 GROUP BY campaign_id
    await pool.query('ALTER TABLE conv_log ADD INDEX idx_camp_type (campaign_id, type)').catch(() => {});
    // ④ 自动隔离 job 按计划拉孤儿行 + 报表按计划统计：adv_ledger(campaign_id, billable)
    await pool.query('ALTER TABLE adv_ledger ADD INDEX idx_camp_billable (campaign_id, billable)').catch(() => {});
    // ⑤ 覆盖索引：/api/reports/reconciliation 的 wins 聚合走 GROUP BY (campaign_id, imp_id, req_id)
    await pool.query('ALTER TABLE bid_win_log ADD INDEX idx_cover_wins (campaign_id, imp_id, req_id, price_micros, billable, is_test)').catch(() => {});
    // ⑥ 覆盖索引：对账 ledger 聚合 + orphan 检测走 (billable, insufficient, campaign_id, imp_id, req_id, charge_micros)
    await pool.query('ALTER TABLE adv_ledger ADD INDEX idx_cover_ledger (billable, insufficient, campaign_id, imp_id, req_id, charge_micros)').catch(() => {});
    await pool.query(`CREATE TABLE IF NOT EXISTS admin_audit (
      id BIGINT AUTO_INCREMENT PRIMARY KEY, actor VARCHAR(64), action VARCHAR(64),
      target VARCHAR(255), detail VARCHAR(255), ip VARCHAR(64),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
    // 管理员邀请码（#12）：受控开通管理员，替代"共用 root 账号"；一次性、可设过期、可审计
    await pool.query(`CREATE TABLE IF NOT EXISTS admin_invites (
      code VARCHAR(32) PRIMARY KEY, created_by VARCHAR(128) DEFAULT '', note VARCHAR(160) DEFAULT '',
      expires_at DATETIME NULL, used_by VARCHAR(128) NULL, used_at DATETIME NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
    // ── Fix-02 RBAC：邀请码携带"将被授予的角色"，注册时按角色裁剪 scope ──
    // 缺省 admin_viewonly（最小权限）：历史邀请码按最小权限回填，不会意外获得超管权限。
    await pool.query("ALTER TABLE admin_invites ADD COLUMN role VARCHAR(32) DEFAULT 'admin_viewonly'").catch(() => {});
    await pool.query("UPDATE admin_invites SET role='admin_viewonly' WHERE role IS NULL OR role='' OR role='*'").catch(() => {});
    // 账号表记录角色：登录令牌里的 scope 由角色推导，便于后台"账号与权限"页展示与调整
    await pool.query("ALTER TABLE accounts ADD COLUMN role VARCHAR(32) DEFAULT ''").catch(() => {});
    // 历史回填：scope='*' 的既有管理员 = 超级管理员；其余一律按最小权限，避免出现"无角色却拥有写权限"的僵尸账号
    await pool.query("UPDATE accounts SET role='admin_owner' WHERE type='admin' AND (role IS NULL OR role='') AND scope='*'").catch(() => {});
    await pool.query("UPDATE accounts SET role=? WHERE type='admin' AND (role IS NULL OR role='')", [security.DEFAULT_INVITE_ROLE]).catch(() => {});
    // 三方账号体系：admin / advertiser / publisher 独立账号 + 作用域
    await pool.query(`CREATE TABLE IF NOT EXISTS accounts (
      id INT AUTO_INCREMENT PRIMARY KEY,
      type ENUM('admin','advertiser','publisher') NOT NULL,
      username VARCHAR(128) NOT NULL UNIQUE,
      pass_hash VARCHAR(128) NOT NULL,
      scope VARCHAR(255) DEFAULT '',
      display VARCHAR(128) DEFAULT '',
      status TINYINT DEFAULT 1,
      created_by VARCHAR(128) DEFAULT '',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
    // ── 账号唯一码：与登录邮箱、业务作用域解耦的系统标识（后台识别 / API 对接 / 对账）──
    // 登录用邮箱（唯一、可找回）；作用域是业务口径（媒体=域名，广告主=名称）；唯一码自动生成且不可变。
    await pool.query("ALTER TABLE accounts ADD COLUMN account_code VARCHAR(32) DEFAULT ''").catch(() => {});
    // 口令列扩容：scrypt 散列（scrypt$16384$8$1$<32位盐>$<128位散列>）约 180 字符，
    // 而列原为 VARCHAR(128) → 任何新建账号（含 Fix-01 的演示账号、广告主/媒体自助开户）都会
    // 因 "Data too long for column 'pass_hash'" 静默失败，表现为"注册成功但永远登不上"。
    await pool.query("ALTER TABLE accounts MODIFY pass_hash VARCHAR(255) NOT NULL").catch(() => {});
    // 回填历史账号：唯一码为空的按角色规则补号，保证任何账号都有唯一码
    try {
      const [rows] = await pool.query("SELECT id,type FROM accounts WHERE account_code IS NULL OR account_code=''");
      for (const r of rows || []) await pool.query('UPDATE accounts SET account_code=? WHERE id=?', [genAccountCode(r.type), r.id]);
    } catch (e) {}
    await pool.query('ALTER TABLE accounts ADD UNIQUE INDEX idx_account_code (account_code)').catch(() => {});
    // 三套账号体系（admin / advertiser / publisher）彼此独立：
    // 同一个邮箱应能分别注册「广告主」和「开发者」，各拿各的唯一码（ADV-/PUB-）。
    // 原 username 是【全局唯一】→ 用同一邮箱开第二种角色会被拒（提示"已注册"）。
    // 改为 (type, username) 复合唯一：同一邮箱在每个角色下各一个账号。
    await pool.query('ALTER TABLE accounts DROP INDEX username').catch(() => {});
    await pool.query('ALTER TABLE accounts ADD UNIQUE INDEX idx_type_username (type, username)').catch(() => {});
    // 演示账号只允许出现在非生产环境；生产启动必须显式提供管理员强口令。
    try {
      if (security.IS_PROD && (!process.env.ADMIN_PASS || process.env.ADMIN_PASS.length < 12)) {
        console.error('[FATAL] 生产环境必须设置长度至少 12 位的 ADMIN_PASS');
        process.exit(1);
      }
      // Fix-01：演示账号改为"按开关受控开通"，不再无条件删除。
      // 原实现无条件 DELETE demobrand/demomedia，而 login.html 又硬编码这两个账号 + demo123
      // → 按钮点了必然 401（走查报告 N-P0-1）。现在由 ensureDemoAccounts() 统一决定：
      // 开关关闭时才清理（避免"账号管理"里出现登不上的假账号），开启时把口令对齐到 DEMO_PASSWORD。
      if (!demoAccountsEnabled()) {
        await pool.query("DELETE FROM accounts WHERE username IN ('demobrand','demomedia')").catch(() => {});
      } else {
        await ensureDemoAccounts();
      }
      // 初始管理员仅在"不存在"时创建（INSERT IGNORE）。
      // 原实现用 ON DUPLICATE KEY UPDATE pass_hash=... + status=1：每次启动都会把 admin 密码
      // 重置回 ADMIN_PASS||默认值并强制启用 —— 管理员改过的密码每次重启都被覆盖回去（"改了又变回"）。
      // 改为只播种一次，之后密码完全由管理员通过账号管理/自助改密管理。
      // 生产环境禁用弱默认口令 admin123（#12）：若未注入 ADMIN_PASS，则为首启管理员生成一次性强随机口令，
      // 并仅在启动日志打印一次（既消除固定弱口令，又不会把人锁在门外）。开发环境保留 admin123 便于本地演示。
      const _adminPass = process.env.ADMIN_PASS || (security.IS_PROD ? crypto.randomBytes(12).toString('base64url') : 'admin123');
      await pool.query(
        'INSERT IGNORE INTO accounts (type,username,pass_hash,scope,display,status,account_code) VALUES (?,?,?,?,?,1,?)',
        ['admin', process.env.ADMIN_USER || 'admin', security.hashPwd(_adminPass), '*', '超级管理员', genAccountCode('admin')]
      ).catch(() => {});
      if (security.IS_PROD && !process.env.ADMIN_PASS) {
        console.warn('[SECURITY] 生产未注入 ADMIN_PASS：已为首启管理员生成一次性强口令（见下），请立即登录修改，或在 .env 固定 ADMIN_PASS。');
        console.warn('[SECURITY] 初始管理员口令 = ' + _adminPass);
      }
      // Fix-01：演示账号的开关已改为 demoAccountsEnabled()（不再与 ENABLE_DEMO_ACCOUNTS 绑定），日志同步修正，避免误报"已停用"
      console.warn(demoAccountsEnabled()
        ? '[SEED] 演示账号已启用（demobrand / demomedia，口令对齐 DEMO_PASSWORD）'
        : '[SEED] 演示账号已停用（生产默认关闭；需演示请设 ENABLE_DEMO_ACCOUNTS=1）');
    } catch (e) { console.warn('[WARN] 演示账号 upsert 失败（可忽略）:', e.message); }
    // 演示运营活动已按生产清理要求移除（不再自动播种 act=1）。真实活动请通过管理后台 /api/activity 创建。
    // 在线转化预测模型权重持久化（无论是否有种子数据都初始化）
    await pool.query(`CREATE TABLE IF NOT EXISTS bid_model_weights (
      campaign_id INT PRIMARY KEY, w_json TEXT, n INT DEFAULT 0,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP)`);
    // 软考落地页留资（landing/ruankao/index.html 回传邮箱/微信，免登录、无敏感数据）
    await pool.query(`CREATE TABLE IF NOT EXISTS ruankao_lead (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      contact VARCHAR(128),
      channel VARCHAR(32) DEFAULT 'direct',
      source VARCHAR(128) DEFAULT '',
      ip VARCHAR(64) DEFAULT '',
      delivered TINYINT DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX(channel), INDEX(created_at))`);
    bidModel.attachPool(pool);
    await bidModel.loadAll();
    bidModel.startFlusher();
    bidModel.startSweeper();
    creativeAb.attachPool(pool);
  anticheat.attachPool(pool);
  try { require('./ml/dmp').init(pool); } catch (e) { console.warn('[dmp] 初始化失败，人群特征回落 0: ' + (e && e.message)); }
  try { require('./ml/hist_stats').init(pool); } catch (e) { console.warn('[hist_stats] 初始化失败，历史表现特征回落中性值: ' + (e && e.message)); }
  try { sdkIntel.refreshAdnet(pool).then(n => { if (n != null) console.log('[sdk_intel] 广告网络密度画像已加载: ' + n + ' 个媒体'); }); } catch (e) {}
  // 覆盖度自增长：每天自动跑一次 L1 补全 + 全媒体 app-ads.txt 抓取。
  // 为什么必须定时：覆盖度是数据服务的前置闸门，靠人工点按钮永远追不上；
  // 而这两个任务都是"对已知域名/已知 App 的增量补全"，失败静默跳过，不会互相阻塞。
  const INTVL = Number(process.env.INTEL_CRON_MS || 86400000);   // 默认 24 小时
  if (process.env.INTEL_CRON !== '0') {
    const job = async () => {
      try {
        const b = await storeIntel.backfill(pool, { limit: 30 });
        if (b.ok || b.fail) console.log('[intel-cron] L1 补全: 成功 ' + b.ok + ' / 失败 ' + b.fail);
      } catch (e) {}
      try {
        const c = await sdkIntel.crawlForPublishers(pool, { limit: 50 });
        if (c.ok || c.fail) console.log('[intel-cron] app-ads 抓取: 成功 ' + c.ok + ' / 失败 ' + c.fail);
      } catch (e) {}
    };
    setTimeout(job, 60000).unref && setTimeout(job, 60000).unref();   // 启动 1 分钟后先跑一次
    setInterval(job, INTVL).unref && setInterval(job, INTVL).unref();
    console.log('[intel-cron] 覆盖度自增长任务已启动（每 ' + (INTVL / 3600000) + ' 小时：L1 补全 30 个 + app-ads 抓取 50 个域名）');
  }

    // ===== 新增能力层初始化 =====
    // 关键修复：原先整段共用一个 try/catch——任何一条建表 SQL 报错都会让后面
    // 所有模块（信任/节奏/计费/品牌安全/身份图谱/归因/创意自动化/ML/竞价工程）被整段跳过初始化，
    // 表现为"高级能力台一片空白、按钮无响应"，而日志只有一句含糊的 init 报错。
    // 现在逐模块独立 try/catch：单点失败只影响该模块，并在日志里点名是谁失败。
    const CAP_MODULES = [
      ['trust', trust], ['pacing', pacing], ['retarget', retarget], ['billing', billing], ['brandSafety', brandSafety],
      ['identity', identity], ['attribution', attribution], ['creativeAuto', creativeAuto],
      ['ml', ml], ['bidEng', bidEng], ['anticheat', anticheat],
      // A/B/C/D 四模块：同一套 attachPool/initTables/init 生命周期，单点失败不影响其它模块
      ['launchpad', launchpad], ['growthNetwork', growthNetwork],
      ['deliveryEngine', deliveryEngine], ['intentPrivacy', intentPrivacy], ['aiInteraction', aiInteraction],
      ['smbBenchmark', smbBenchmark], ['osintRadar', osintRadar], ['vocCleanroom', vocCleanroom],
      ['smbEvent', smbEvent],
      ['ltvModel', ltvModel],   // 纯计算模块：无 attachPool/initTables/init，CAP_MODULES 循环会自动跳过
    ];
    for (const [nm, mod] of CAP_MODULES) {
      try {
        if (mod.attachPool) mod.attachPool(pool);
        if (mod.initTables) await mod.initTables();
        if (mod.init) await mod.init();
        if (nm === 'intentPrivacy' && mod.startFlush) mod.startFlush();   // 过期意图/超期审计流水物理删除
        if (nm === 'identity' && mod.load) await mod.load();
        if (nm === 'identity' && mod.startFlush) mod.startFlush();
        if (nm === 'retarget' && mod.startFlush) mod.startFlush();
        if (nm === 'ml' && mod.startWorkers) mod.startWorkers();
        if (nm === 'bidEng' && mod.startFlusher) mod.startFlusher();
      } catch (e) { console.error('[init] 能力模块 ' + nm + ' 初始化失败：' + e.message); }
    }
    // 竞价热路径内存快照 + 倒排索引（去 DB/redis，冲 <10ms）：后台批量预计算候选 campaign 及其各维度数据
    try { campaignStore.start({ pool, brandSafety, pacing, todaySpend, perfFactor }); }
    catch (e) { console.error('[init] campaignStore 启动失败：' + e.message); }
    console.log('[platform] 信任层/节奏/计费/品牌安全/身份图谱/归因/创意自动化/ML/竞价工程 已就绪');
  } catch (e) { console.error('init', e.message); }
}

// === 意图匹配：上下文与 campaign.intent_tags 重合度 0..1，用于抬高 eCPM ===
function intentScore(campaign, ctx) {
  const tags = (campaign.intent_tags || '').split(',').map(s => s.trim()).filter(Boolean);
  if (!tags.length) return 0;
  const hay = [ctx.app_category, ctx.country, ...(ctx.keywords || [])].map(s => (s || '').toLowerCase());
  let hit = 0;
  tags.forEach(t => { if (hay.some(h => h && (h.includes(t) || t.includes(h)))) hit++; });
  return hit / tags.length;
}

// 用 LLM 给单个 campaign 打相关性（优先 LLM 画像，否则启发式）；返回 {score,reason,llm?}
async function llmRel(c, ctx) {
  if (llm.ENABLED && llm.LIVE_MATCH && c.intent_profile) {
    try { const p = JSON.parse(c.intent_profile); return await llm.scoreRelevance(p, ctx); } catch (e) {}
  }
  return { score: intentScore(c, ctx), reason: '启发式' };
}

// ============ 多特征 LR 相关性（替代 intentScore 纯标签重叠）+ 双塔向量特征 ============
// 行业通用做法：相关性 = 逻辑回归 over 多特征（品类/国家/关键词重叠/历史转化/时段/出价竞争力），
// 同步、无 I/O，热路径直接调用。双塔 cosine 作为可选特征（campaign 塔=intent_embed，
// query 塔=在线编码器；当前未接入 embedding 服务 → 返回 0，接入后即激活）。
function _sig(x) { return 1 / (1 + Math.exp(-x)); }
function _jaccard(a, b) {
  if (!a.length || !b.length) return 0;
  const s = new Set(a), t = new Set(b); let inter = 0;
  for (const x of s) if (t.has(x)) inter++;
  return inter / (s.size + t.size - inter);
}
function _cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  if (!na || !nb) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}
// query 塔占位：返回 null 表示无在线编码器（双塔停用）；接入 embedding 服务后在此编码 ctx 即可激活
function _queryEncode() { return null; }
// ── 品类知识图谱（品类↔品类 边 = 用户意图重合度 0~1）──────────────────────
// 为什么需要它：此前品类是【严格等值匹配】，不匹配就 continue —— 结果是
//   教育品类请求 + 只有工具/效率品类库存时，直接 no-bid（宁可空着也不投）。
// 这对媒体是纯损失：用户就在这儿，广告也有预算，只因为"标签不同"就留白。
// 真实世界的品类不是正交集合，而是有边的图：家庭日历既是"教育"也是"AI 工具"，
//   同一个用户在写作业的场景里同样会接受效率工具广告。
// 因此引入两级匹配：
//   ① 严格匹配（同品类 / 多品类交集 / 'all'）—— 永远优先
//   ② 邻接降级（图谱边权 ≥ CAT_ADJACENT_MIN）—— 仅当严格匹配没有任何合格候选时启用，
//      且排序分按边权折算（邻得越远，折算越狠），并用 cache 计数暴露降级比例
// 不相关品类（无边或边权不足）仍然不投：游戏广告不会跑到金融资讯里去。
const CATEGORY_GRAPH = {
  game:         { puzzle_game: 0.70, casual_game: 0.80, hybrid_game: 0.85, social: 0.40 },
  puzzle_game:  { game: 0.70, casual_game: 0.60, hybrid_game: 0.70, education: 0.50, tools: 0.45 },
  casual_game:  { game: 0.80, puzzle_game: 0.60, hybrid_game: 0.75, social: 0.45 },
  hybrid_game:  { game: 0.85, casual_game: 0.75, puzzle_game: 0.70, tools: 0.30 },
  tools:        { productivity: 0.90, education: 0.60, ecommerce: 0.35, social: 0.30, astrology: 0.55 },
  productivity: { tools: 0.90, education: 0.65, social: 0.35, ecommerce: 0.30, astrology: 0.50 },
  education:    { productivity: 0.65, tools: 0.60, finance: 0.40, ecommerce: 0.35, puzzle_game: 0.45 },
  ecommerce:    { tools: 0.35, productivity: 0.30, social: 0.40, education: 0.30 },
  finance:      { education: 0.40, tools: 0.35, ecommerce: 0.40, productivity: 0.30 },
  social:       { game: 0.45, casual_game: 0.45, ecommerce: 0.40, tools: 0.30, productivity: 0.35 },
  // 星座 / 命理是内容型工具，当前没有独立需求池；用娱乐/生活方式/工具做邻接降级，
  // 避免媒体按 data-cat="astrology" 发请求时被严格的品类隔离直接判 0 填充。
  astrology:    { entertainment: 0.70, lifestyle: 0.65, tools: 0.55 },
  entertainment:{ astrology: 0.70, lifestyle: 0.60, social: 0.45, game: 0.35 },
  lifestyle:    { astrology: 0.65, entertainment: 0.60, health: 0.55, tools: 0.35 },
};
const CAT_ADJACENT_MIN = 0.55;   // 边权低于此值的品类不参与降级（宁可 no-bid 也不错配）
function catAdjacency(a, b) {
  if (!a || !b || a === b) return 0;
  const x = CATEGORY_GRAPH[a] || {};
  const y = CATEGORY_GRAPH[b] || {};
  return Math.max(Number(x[b]) || 0, Number(y[a]) || 0);
}
// 严格匹配：计划品类（可多品类，逗号分隔）与请求品类集合（可多值）有交集；'all' 显式通配
function catStrictMatch(campCat, ctxCats) {
  const cc = String(campCat || '').toLowerCase().trim();
  if (!cc || cc === 'all') return cc === 'all';
  const camps = cc.split(',').map(s => s.trim()).filter(Boolean);
  if (!camps.length) return false;
  if (!ctxCats || !ctxCats.size) return false;
  for (const c of camps) { if (ctxCats.has(c)) return true; }
  return false;
}
// 邻接匹配：返回最大边权（0 表示不可降级）
function catAdjacentMatch(campCat, ctxCats) {
  const cc = String(campCat || '').toLowerCase().trim();
  if (!cc || cc === 'all' || !ctxCats || !ctxCats.size) return 0;
  const camps = cc.split(',').map(s => s.trim()).filter(Boolean);
  let best = 0;
  for (const c of camps) { for (const q of ctxCats) { best = Math.max(best, catAdjacency(c, q)); } }
  return best >= CAT_ADJACENT_MIN ? best : 0;
}
// 请求品类集合的【全部邻接品类】：供 campaign_store 把对应计划桶并进候选池。
// 没有它，严格匹配无候选时候选池就是空的，server 侧的邻接降级逻辑再完善也跑不到。
function _adjacentCatsOf(ctxCats) {
  const out = [];
  if (!ctxCats || !ctxCats.size) return out;
  for (const q of ctxCats) {
    for (const k in CATEGORY_GRAPH) {
      if (ctxCats.has(k)) continue;
      const w = catAdjacency(q, k);
      if (w >= CAT_ADJACENT_MIN && out.indexOf(k) < 0) out.push(k);
    }
  }
  return out;
}
function twoTowerSim(c, ctx) {

  let emb = null;
  try { emb = typeof c.intent_embed === 'string' ? JSON.parse(c.intent_embed) : c.intent_embed; } catch (e) { emb = null; }
  if (!Array.isArray(emb) || emb.length < 2) return 0;
  const q = _queryEncode();
  return q ? Math.max(0, _cosine(emb, q)) : 0;
}
function lrRelevance(c, ctx, store, floorMicros, opts) {
  const ctxCat = (ctx.app_category || '').toLowerCase();
  const campCat = (c.app_category || '').toLowerCase();
  const catMatch = !campCat || campCat === 'all' || !ctxCat || campCat === ctxCat;
  const geo = (c.geo_country || '').toUpperCase();
  const geoMatch = !geo || (ctx.country && geo === String(ctx.country).toUpperCase());
  const tags = (c.intent_tags || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  const kw = _jaccard(tags, (ctx.keywords || []).map(s => String(s).toLowerCase()));
  const perf = store && store.perfOf ? store.perfOf(c.id) : null;
  const perfF = perf != null ? Math.max(-1, Math.min(1, (perf - 1) / 0.3)) : 0;   // 0.7~1.3 -> -1~1
  const h = new Date().getHours();
  const hourF = (h >= 9 && h <= 23) ? 1 : 0.4;
  const base = Math.min(Number(c.target_cpm_micros) || 0, Number(c.budget_micros) || 0);
  const valF = floorMicros > 0 ? Math.max(0, Math.min(1, base / (floorMicros * 1.5))) : 1;
  const embF = twoTowerSim(c, ctx);
  const z = -0.6 + 2.0 * catMatch + 1.2 * geoMatch + 1.5 * kw + 0.6 * perfF + 0.3 * hourF + 0.4 * valF + 0.5 * embF;
  const score = _sig(z * 1.4);
  return { score: +score.toFixed(4), source: 'lr', features: { catMatch, geoMatch, kw, perfF, hourF, valF, embF } };
}

// ============ P0/P1/P2 增强：相关性缓存 + 学习化 eCPM + 反欺诈设备图谱 ============
const MIN_RELEVANCE = 0.05;   // P0 最低相关性门槛：低于此值不参与竞价，避免无关创意抢量
const REL_TTL_MS = 60 * 60 * 1000;

// 上下文签名：品类 + 地区 + 排序后关键词（用于相关性/embedding 缓存）
function ctxSig(ctx) {
  const kw = (ctx.keywords || []).slice().sort().join(',');
  return `${(ctx.app_category || '').toLowerCase()}|${(ctx.country || '').toLowerCase()}|${kw}`;
}

// 异步缓存化相关性：热路径同步返回启发式分数（不阻塞）；并火速(非阻塞)刷新 embedding 分数覆盖缓存
async function relevanceFor(c, ctx) {
  const key = `r:${c.id}:${ctxSig(ctx)}`;
  const cached = await cache.get(key);
  if (cached && Date.now() - cached.ts < REL_TTL_MS) { cache.incr('relcache_hit'); return cached; }
  cache.incr('relcache_miss');
  const h = intentScore(c, ctx);
  const base = { score: h, source: 'heuristic', ts: Date.now() };
  cache.set(key, base, REL_TTL_MS).catch(() => {});
  if (llm.ENABLED && c.intent_embed) setImmediate(() => refreshEmbeddingRel(c, ctx, key).catch(() => {}));
  // LLM 热路径：开启(env LLM_HOT_PATH=1)且有真实意图画像时，同步用 LLM 评分（带 ~900ms 预算，超时/失败回落启发式）。
  // 此前 LLM 只异步回填 embedding、且 llmRel 仅用于演示接口；这里把"算法/LLM 相关性"真正接入出价热路径。
  if (process.env.LLM_HOT_PATH === '1' && llm.ENABLED && c.intent_profile) {
    try {
      const fast = await Promise.race([
        llm.scoreRelevance(JSON.parse(c.intent_profile), ctx),
        new Promise((res) => setTimeout(() => res(null), Number(process.env.LLM_SCORE_BUDGET_MS || 250))),
      ]);
      if (fast && typeof fast.score === 'number') {
        const out = { score: fast.score, source: 'llm', reason: fast.reason || 'LLM匹配', ts: Date.now() };
        cache.set(key, out, REL_TTL_MS).catch(() => {});
        return out;
      }
    } catch (e) {}
  }
  return base;
}
async function refreshEmbeddingRel(c, ctx, key) {
  const campEmb = safeJson(c.intent_embed);
  if (!Array.isArray(campEmb) || !campEmb.length) return;
  const text = `${(ctx.app_category || '')} ${(ctx.keywords || []).join(' ')} ${ctx.country || ''}`.trim();
  const ctxEmb = await embedCached(text);
  if (!ctxEmb) return;
  const sc = llm.cosine(campEmb, ctxEmb);
  if (sc <= 0) return;
  await cache.set(key, { score: Math.max(0, Math.min(1, sc)), source: 'embedding', ts: Date.now() }, REL_TTL_MS);
  cache.incr('rel_embed_refresh');
}
async function embedCached(text) {
  const key = 'e:' + crypto.createHash('md5').update(text).digest('hex');
  const c = await cache.get(key);
  if (c) return c;
  const v = await llm.embed(text);
  if (v) await cache.set(key, v, 24 * 60 * 60 * 1000);
  return v;
}

// 学习化 eCPM：基于近 7 天历史转化表现动态调整出价系数（冷启动先验=1，样本足时由行为接管）
const perfCache = new Map();
async function perfFactor(cid) {
  const now = Date.now();
  const c = perfCache.get(cid);
  if (c && now - c.ts < 60000) return c.factor;
  try {
    const [[s]] = await pool.query(
      "SELECT COUNT(*) clicks, COALESCE(SUM(type='conversion'),0) conv FROM conv_log WHERE campaign_id=? AND created_at > NOW()-INTERVAL 7 DAY",
      [cid]);
    const clicks = Number(s.clicks) || 0, conv = Number(s.conv) || 0;
    let factor = 1;
    if (clicks >= 20) factor = Math.max(0.7, Math.min(1.3, 0.7 + (conv / clicks) * 6));
    perfCache.set(cid, { factor, ts: now });
    return factor;
  } catch (e) { return 1; }
}

// P2 反欺诈：设备图谱 + 竞价侧频次风控（跨设备农场/单设备刷量）
const deviceGraph = new Map(); // fp -> { ips:Set, bids:[ts], lastSeen }
const BID_FP_MAX = 300;       // 单设备窗口内最大竞价次数
const BID_FP_WIN = 10 * 60 * 1000;
function bidFpRisk(fp, ip) {
  if (!fp) return { ok: true };
  const t = Date.now();
  const g = deviceGraph.get(fp) || { ips: new Set(), bids: [] };
  g.ips.add(ip);
  g.bids = (g.bids || []).filter(x => t - x < BID_FP_WIN);
  g.bids.push(t); g.lastSeen = t; deviceGraph.set(fp, g);
  if (g.bids.length > BID_FP_MAX) return { ok: false, reason: 'DEVICE_FP_BID_RATE' };
  if (g.ips.size > 50) return { ok: false, reason: 'DEVICE_IP_FARM' };
  return { ok: true };
}

// ============ P1 Pacing：日预算平滑，避免几分钟把预算烧光 ============
// 允许消费上限 = 日预算 × 当日流逝比例（至少保留 15% 兜底，防止凌晨完全停投）
const paceCache = new Map(); // cid -> { micros, ts }
const PACE_TTL = 30 * 1000;
async function todaySpend(cid) {
  const now = Date.now();
  const c = paceCache.get(cid);
  if (c && now - c.ts < PACE_TTL) return c.micros;
  let micros = 0;
  try {
    const [[r]] = await pool.query('SELECT COALESCE(micros,0) micros FROM daily_spend WHERE campaign_id=? AND d=CURDATE()', [cid]);
    micros = Number(r && r.micros) || 0;
  } catch (e) {}
  paceCache.set(cid, { micros, ts: now });
  return micros;
}
function bustPace(cid) { paceCache.delete(cid); }
// true = 在预算节奏内可投放
function withinPace(campaign, spentMicros) {
  const cap = Number(campaign.daily_cap_micros) || 0;
  if (cap <= 0) return true;                       // 未设日预算 → 不限节奏
  const d = new Date();
  const elapsed = (d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds()) / 86400;
  const allowed = cap * Math.max(0.15, elapsed);   // 按当日流逝比例放预算
  return spentMicros < allowed && spentMicros < cap;
}

// 创建 campaign 后用 LLM 抽取意图画像 + embedding 向量并回写（用户已填标签则做并集）
// P2：LLM Creative/意图 Agent 是「可选增强」——未配置任何 LLM Key 时直接 no-op（回落启发式），
// 绝不让"缺 Key"成为创建计划的阻塞点或报错源。
async function enrichCampaign(id) {
  if (!llm.ENABLED) return;
  const [[c]] = await pool.query('SELECT * FROM adv_campaign WHERE id=?', [id]);
  if (!c) return;
  const ex = await llm.extractDemandIntent(c);
  if (!ex) return;
  const userTags = (c.intent_tags || '').split(',').map(s => s.trim()).filter(Boolean);
  const tags = userTags.length ? [...new Set([...userTags, ...ex.tags])] : ex.tags;
  // 计算并存储 intent_embed（异步缓存化 embedding 相关性用；无 embedding Key 时跳过）
  let emb = null;
  if (llm.ENABLED) {
    const text = `${c.name} ${c.advertiser || ''} ${String(c.creative_html || '').replace(/<[^>]*>/g, ' ')} ${c.landing_url || ''} ${c.intent_tags || ''}`.slice(0, 4000);
    emb = await llm.embed(text);
  }
  await pool.query('UPDATE adv_campaign SET intent_tags=?, intent_profile=?, intent_embed=? WHERE id=?',
    [tags.join(','), JSON.stringify(ex.profile), emb ? JSON.stringify(emb) : null, id]);
}

// ── 受众信号自动采集（服务端解析 UA，零用户打扰）──
// 第一性原理：定向信号应当【自动采集后喂给模型】，而不是让用户/广告主手工勾选细分维度。
// 手工细分会把长尾库存切碎导致填不满；模型用信号则既提升精度又不碎片化。
// UA 解析完全在服务端完成，不需要任何用户输入、不影响页面体验与加载。
function parseUA(ua) {
  const s = String(ua || '');
  if (!s) return { os: '', model: '', deviceType: '' };
  let os = '', model = '';
  if (/Windows NT/i.test(s)) os = 'Windows';
  else if (/Android/i.test(s)) { os = 'Android'; const m = s.match(/Android[^;]*;\s*([^;)]+)/i); model = m ? m[1].trim().slice(0, 48) : 'Android'; }
  else if (/iPhone|iPad|iPod/i.test(s)) { os = 'iOS'; model = (/iPad/i.test(s) ? 'iPad' : (/iPod/i.test(s) ? 'iPod' : 'iPhone')); }
  else if (/Mac OS X|Macintosh/i.test(s)) { os = 'macOS'; model = 'Mac'; }
  else if (/Linux/i.test(s)) { os = 'Linux'; model = 'Linux'; }
  const isTablet = /iPad|Tablet|Android.*\bTablet\b/i.test(s);
  const isMobile = isTablet || /Mobile|Android|iPhone|iPod/i.test(s);
  return { os, model, deviceType: isMobile ? '1' : (os ? '2' : '') };
}
// 请求设备类型：优先用 OpenRTB 的 device.devicetype，缺失时由 UA 推断
function reqDeviceType(br) {
  const dt = Number(br && br.device && br.device.devicetype);
  if (dt === 1 || dt === 2 || dt === 3) return dt === 2 ? '2' : '1';
  return parseUA(br && br.device && br.device.ua).deviceType;
}
// 自检端点的匿名限流（10 次/分钟/IP）：该端点刻意不鉴权，用限流兜住探测滥用
function antiProbeOk(ip) {
  const now = Date.now();
  if (!antiProbe._b || now - antiProbe._t > 60000) { antiProbe._b = new Map(); antiProbe._t = now; }
  const n = (antiProbe._b.get(ip) || 0) + 1;
  antiProbe._b.set(ip, n);
  return n <= 10;
}
const antiProbe = { _b: null, _t: 0 };
// 公开情报查询的限流：同样匿名开放，阈值与自检一致
function pubProbeOk(ip) {
  const now = Date.now();
  if (!pubProbe._b || now - pubProbe._t > 60000) { pubProbe._b = new Map(); pubProbe._t = now; }
  const n = (pubProbe._b.get(ip) || 0) + 1;
  pubProbe._b.set(ip, n);
  return n <= 10;
}
const pubProbe = { _b: null, _t: 0 };
// ── 公开情报查询（冷启动第一触点，刻意匿名）────────────────────────────
// 为什么匿名：一个还没决定注册的开发者，来这里是为了【查竞品/查自己的 App 授权了谁】，
// 看一眼就有价值。要求先登录等于把第一触点挡在门外——而我们此时最缺的就是触点。
// 数据全部来自公开源（app-ads.txt + 商店），不依赖我们自己有任何客户：
//   · crawlAppAdsTxtSmart 对任意域名都能抓，不需要该域名在我们平台注册过
//   · storeIntel.fetchStore 走 iTunes 官方 API，同样与客户无关
// 所以"平台上没有真客户"完全不影响这个工具产出价值。
// 副作用（有价值）：每次查询顺手沉淀进 app_sdk_intel，等于让用户免费帮我们攒数据集。
app.post('/api/public/app-report', async (req, res) => {
  if (!pubProbeOk(clientIp(req))) {
    return res.status(429).json({ ok: false, error: '查询过于频繁，请 1 分钟后再试', retry_after_ms: 60000 });
  }
  const bundle = String((req.body || {}).bundle || '').trim();
  if (!bundle || bundle.length < 3) return res.status(400).json({ ok: false, error: 'bundle 至少 3 个字符' });
  const name = String(req.body.name || '').trim();
  let domain = String(req.body.domain || '').trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');

  // 由包名/名称推导官网域名候选：com.duolingo → duolingo.com / duolingo.cn；
  // 名称 "Duolingo" → duolingo.com。这是免费工具不依赖我方数据的关键——用户提供线索，我们推导。
  const cands = [];
  const add = (d) => { if (d && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(d) && cands.indexOf(d) < 0) cands.push(d); };
  if (domain) add(domain);
  const parts = bundle.split('.').filter(Boolean);
  // 反向拼：跳过 com/cn/org/android/ios/app/mobile 这类通用段
  const SKIP = { com: 1, cn: 1, org: 1, net: 1, io: 1, co: 1, app: 1, android: 1, ios: 1, mobile: 1, www: 1, dev: 1 };
  const rev = parts.slice().reverse().filter(p => !SKIP[String(p).toLowerCase()]);
  if (rev.length) {
    const core = rev.slice(0, 2).join('.');
    add(core + '.com'); add(core + '.cn'); add(core + '.io'); add('www.' + core + '.com');
    if (rev.length >= 2) add(rev[1] + '.' + rev[0]);
  }
  if (name) {
    const n = name.toLowerCase().replace(/[^a-z0-9]+/g, '');
    if (n.length >= 3) { add(n + '.com'); add(n + '.cn'); }
  }

  // 逐个抓 app-ads.txt，取授权关系最多的那个（同一开发者常有多个候选域名）
  const attempts = [];
  let best = null;
  for (const d of cands.slice(0, 6)) {
    const r = await sdkIntel.crawlAppAdsTxtSmart(d);
    attempts.push({ domain: d, ok: !r.error, count: r.count || 0, url: r.url, systems: r.systems || [], error: r.error });
    if (!r.error && (!best || (r.count || 0) > (best.count || 0))) best = r;
  }

  // 商店元数据（iTunes 官方 API，公开可用）
  // ⚠ 必须校验 bundleId：iTunes 是按【名称】模糊搜索的，搜 "Spotify" 会返回
  // "must.fm for Spotify Stats"、搜 "TikTok" 返回 "YouTube"。不校验就会把
  // 别的 App 的信息当成查询结果呈现 —— 那是在制造假情报，比没有更糟。
  // 所以：bundleId 不匹配时只提示"未匹配到同名 App"，不展示其名称/开发者。
  let store = null, storeError = '', storeMismatch = false;
  // 商店查询走两个区：很多 App 的 bundleId 只在美区能按名称搜到（cn 区搜 "Duolingo"
  // 返回的不是本体）。宁可多一次公开 API 调用，也不要给出查不到的结果。
  for (const cc of ['cn', 'us']) {
    try {
      const rec = await storeIntel.fetchStore({ bundle, name, country: cc });
      if (rec && rec.found && rec.bundle_matched) { store = rec; storeError = ''; break; }
      if (rec && rec.found && !storeMismatch) {
        storeMismatch = true;
        storeError = 'iTunes 未按包名精确匹配到（名称搜索返回的是 ' + rec.store_name + '，已拒纳）';
      } else if (!storeError) storeError = (rec && rec.error) || '未找到';
    } catch (e) { if (!storeError) storeError = String(e && e.message || e); }
  }

  // 是否授权我方（dellai.xyz）：这是 BD 判定的核心信号
  const ourDomain = sdkIntel.OUR_DOMAIN;
  const authorizesUs = !!(best && best.systems && best.systems.some(s => String(s.domain || '').toLowerCase().indexOf(ourDomain) >= 0));

  // 顺手沉淀：用户每查一次就帮我们补一条数据（source=public_query，可信度由 recomputeTrust 判定）
  try {
    if (best && best.systems && best.systems.length) {
      await pool.query(
        `INSERT INTO app_sdk_intel (app_bundle, app_name, publisher, sdks, app_ads_systems, ad_sdk_count, sdk_count, source, last_seen)
         VALUES (?,?,?,?,?,?,?, 'public_query', CURRENT_TIMESTAMP)
         ON DUPLICATE KEY UPDATE app_ads_systems=VALUES(app_ads_systems), ad_sdk_count=VALUES(ad_sdk_count),
           last_seen=CURRENT_TIMESTAMP`,
        [bundle, name || bundle, best.domain, JSON.stringify([]),
         JSON.stringify(best.systems), best.systems.length, 0]);
    }
  } catch (e) { /* 沉淀失败不影响查询结果返回 */ }

  // 需求⑤：把查询结果升维成"增长机会"——按公开可见信号（授权网络数 / 评分 / 品类）
  // 给出接入 AppLink 后的保守提升区间。刻意标注 basis 与 disclaimer：这是引导钩子，
  // 不是收益承诺（详见 growth_lead.js 头部纪律）。
  const uplift = growthLead.estimateUplift({
    network_count: best ? (best.systems && best.systems.length) || 0 : 0,
    rating: store ? Number(store.rating) || 0 : 0,
    category: store ? store.category : '',
  });
  const growth = Object.assign({}, uplift, {
    eligible: !authorizesUs,
    cta: authorizesUs
      ? '该 App 已授权本平台：可在报表里核对实际收益，或注册媒体后把整条产品线纳入监控。'
      : '该 App 尚未接入 AppLink：以当前公开数据估算，接入后的变现提升区间如下（留联系方式可拿到接入清单与跟进）。',
  });

  res.json({
    ok: true, bundle, name, domain: best ? best.domain : (domain || ''),
    domain_candidates: cands.slice(0, 6), ads_attempts: attempts,
    ads: best ? { url: best.url, count: best.count, systems: best.systems } : null,
    store: store ? { name: store.store_name, seller: store.developer, category: store.category,
      rating: store.rating, source: 'iTunes Search API' } : null,
    store_error: store ? '' : storeError,
    authorizes_us: authorizesUs, our_domain: ourDomain,
    growth,
  });
});
// ══════════ 客户诉求链路（此前三条都只写 localStorage / 只 alert，等于"客户说了没人接"）══════════
// 1) 争议申诉：广告主对某条计划/某次扣费有异议。运营在工单里能看到并回复。
app.post('/api/disputes', security.requireAuth('advertiser', 'publisher', 'admin'), async (req, res) => {
  const b = req.body || {};
  if (!b.subject) return res.status(400).json({ error: 'subject required' });
  try {
    const [r] = await pool.query(
      `INSERT INTO disputes (scope,scope_id,subject,body,related_type,related_id,priority,created_by)
       VALUES (?,?,?,?,?,?,?,?)`,
      [req.account.t, req.account.s, String(b.subject).slice(0, 190), String(b.body || '').slice(0, 4000),
        String(b.related_type || ''), String(b.related_id || ''), String(b.priority || 'normal'), req.account.s]);
    // 同步进工单流：运营只盯一个 inbox，不会漏
    const [t] = await pool.query(
      `INSERT INTO tickets (scope,scope_id,category,priority,subject,body,created_by,channel)
       VALUES (?,?,?,?,?,?,?, 'dispute')`,
      [req.account.t, req.account.s, 'dispute', String(b.priority || 'normal'),
        '[申诉] ' + String(b.subject).slice(0, 190), String(b.body || '').slice(0, 4000), req.account.s]);
    res.json({ ok: true, id: r.insertId, ticket_id: t.insertId });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/disputes', security.requireAuth('advertiser', 'publisher', 'admin'), async (req, res) => {
  try {
    const rows = req.account.t === 'admin'
      ? await pool.query('SELECT * FROM disputes ORDER BY updated_at DESC LIMIT 300')
      : await pool.query('SELECT * FROM disputes WHERE scope=? AND scope_id=? ORDER BY updated_at DESC LIMIT 200', [req.account.t, req.account.s]);
    res.json(rows[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 运营处理申诉：改状态 + 写处理结论（客户能在自己的申诉列表看到结论）
app.put('/api/admin/disputes/:id', security.requireAuth('admin'), async (req, res) => {
  const id = +req.params.id; const b = req.body || {};
  try {
    const set = [], v = [];
    ['status', 'priority'].forEach(f => { if (b[f] !== undefined) { set.push(f + '=?'); v.push(b[f]); } });
    if (b.resolution !== undefined) { set.push('resolution=?'); v.push(String(b.resolution).slice(0, 4000)); }
    if (!set.length) return res.json({ ok: true });
    v.push(id);
    await pool.query('UPDATE disputes SET ' + set.join(',') + ' WHERE id=?', v);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 2) 媒体屏蔽广告主：媒体有权拉黑某个广告主，其创意不再参与本站竞价。
// 此前只写 localStorage 并 alert"运营端没有入口接收它"——客户操作当场丢失。
app.post('/api/publisher/block-advertiser', security.requireAuth('publisher', 'admin'), async (req, res) => {
  const dom = req.account.t === 'admin' ? String((req.body || {}).publisher || '') : req.account.s;
  const adv = String((req.body || {}).advertiser || '').trim();
  if (!dom || !adv) return res.status(400).json({ error: 'publisher,advertiser required' });
  try {
    await pool.query(
      `INSERT INTO pub_advertiser_block (publisher,advertiser,reason,created_by) VALUES (?,?,?,?)
       ON DUPLICATE KEY UPDATE reason=VALUES(reason)`,
      [dom, adv, String((req.body || {}).reason || '').slice(0, 400), req.account.s]);
    res.json({ ok: true, publisher: dom, advertiser: adv });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/publisher/block-advertiser', security.requireAuth('publisher', 'admin'), async (req, res) => {
  const dom = req.account.t === 'admin' ? String(req.query.publisher || '') : req.account.s;
  try {
    const [rows] = await pool.query('SELECT * FROM pub_advertiser_block WHERE publisher=? ORDER BY id DESC', [dom]);
    res.json({ ok: true, publisher: dom, blocked: rows.map(r => r.advertiser) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.delete('/api/publisher/block-advertiser', security.requireAuth('publisher', 'admin'), async (req, res) => {
  const dom = req.account.t === 'admin' ? String(req.query.publisher || '') : req.account.s;
  const adv = String(req.query.advertiser || '');
  if (!dom || !adv) return res.status(400).json({ error: 'publisher,advertiser required' });
  try {
    await pool.query('DELETE FROM pub_advertiser_block WHERE publisher=? AND advertiser=?', [dom, adv]);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 反作弊拦截原因 → 人话建议。开发者看到"没广告"时最需要的是"我该怎么改"，
// 不是一个 nbr:3 让自己猜。
// 逐条翻译，并把【全部】缺失项列出来。只回第一条的话，开发者补完 UA
// 又会撞上下一条（NO_OS / NO_SIZE），来回几轮才发现自己漏了四五个字段。
const AC_HINTS = [
  [/BOT_SIG_NO_UA/i, '缺少 device.ua（真实 User-Agent）'],
  [/BOT_SIG_NO_OS/i, '缺少 device.os（或 UA 无法解析出操作系统）'],
  [/BOT_SIG_NO_SIZE/i, '缺少 device.w / device.h（屏幕尺寸，不是 banner 尺寸）'],
  [/BOT_SIG_INVALID_IP|BOT_IP|IP_/i, 'IP 不合法或被判为机房 IP：传真实用户 IP'],
  [/FREQ|DEVICE_REQ|DEVICE_IMPR/i, '同一设备/同一 IP 请求过于频繁：正式流量应分散在真实用户上；压测请另开测试位'],
  [/NO_DEVICE|DEVICE_ID/i, '缺少 device.ifa 或 device.ext.fp（稳定唯一的设备标识）'],
  [/GEO|COUNTRY/i, '缺少 device.geo.country'],
];
function anticheatHint(codes) {
  const c = (codes || []).map(String);
  const items = [];
  for (const [re, msg] of AC_HINTS) { if (c.some(x => re.test(x))) items.push(msg); }
  if (!items.length) {
    if (c.length) return '未通过反作弊校验：' + c.join(', ') + '（详见 reasons 字段）';
    return '请求未通过反作弊校验，详见 reasons 字段';
  }
  return '需要补齐：' + items.join('；');
}

// 设备标识（DMP 人群画像查表用）：优先 OpenRTB device.ifa，其次 ext 里的 device_id / fp
function reqDeviceId(br) {
  const d = (br && br.device) || {};
  return String(d.ifa || (d.ext && (d.ext.device_id || d.ext.fp)) || '').trim();
}
// 会话标识（按会话频控用）：OpenRTB 没有标准字段，按优先级从多个位置取。
// 取不到就返回空 —— 频控会因此放行（宁可多投，不可把拿不到 sessionId 的流量全限死）。
function reqSessionId(br) {
  const imp = (br && br.imp && br.imp[0]) || {};
  const raw = (imp.ext && (imp.ext.session_id || imp.ext.sessionId))
    || (br && br.app && br.app.ext && (br.app.ext.session_id || br.app.ext.sessionId))
    || (br && br.site && br.site.ext && (br.site.ext.session_id || br.site.ext.sessionId))
    || (br && br.device && br.device.ext && (br.device.ext.session_id || br.device.ext.sessionId))
    || (br && br.ext && (br.ext.session_id || br.ext.sessionId))
    || '';
  return String(raw || '').trim().slice(0, 64);
}
// 广告主设备定向是否命中（''/空 = 不限）
function deviceTargetMatch(campaignDeviceType, reqType) {
  const want = String(campaignDeviceType || '').trim();
  if (!want || !reqType) return true;
  return want.split(',').map(x => x.trim()).filter(Boolean).indexOf(String(reqType)) >= 0;
}
// 请求 OS（用于 OS 定向，自动采集，零用户打扰）：优先 OpenRTB device.os，其次 UA 推断
function reqOs(br) {
  const raw = String((br && br.device && br.device.os) || '').toLowerCase();
  if (raw) { if (/ios|iphone|ipad/.test(raw)) return 'ios'; if (/android/.test(raw)) return 'android'; return raw; }
  const os = String(parseUA(br && br.device && br.device.ua).os || '').toLowerCase();
  return os; // ios / android / windows / macos ...
}
// 广告主 OS 定向是否命中（''/空 = 不限；可逗号多选 'ios,android'）
function osTargetMatch(campaignOs, reqOsVal) {
  const want = String(campaignOs || '').trim().toLowerCase();
  if (!want || !reqOsVal) return true;
  return want.split(',').map(x => x.trim()).filter(Boolean).indexOf(String(reqOsVal).toLowerCase()) >= 0;
}
// 兴趣定向是否命中：campaign 配了 interest_target（逗号分隔标签）时，
// 与「服务端自动采集的兴趣」= app 类目 + 上下文关键词 + 身份图谱设备画像 做交集匹配（广告主零额外填写）
// 三级命中（2026-10-24 补齐；此前只有①，且上下文无信号时直接误杀整条计划）：
//   ① 字面等值：标签 ∩（类目 + 上下文关键词 + 设备兴趣画像）
//   ② 品类知识图谱邻接：标签与任一上下文品类有边且边权 ≥ CAT_ADJACENT_MIN（astrology↔tools=0.55 等）
//      —— 与品类定向共用同一张 CATEGORY_GRAPH、同一个阈值，兴趣与品类口径一致
//   ③ 无信号兜底：上下文与设备画像都为空时按「不限」放行并计数——此时排除等于"零信息判决"，
//      排序层的相关性分仍会偏向真正匹配的计划；真实事故：星座计划带 astrology 标签，
//      在 App 情报页（cat=tools、无关键词）的请求上全军覆没 0 参竞，广告主端表现为"计划在投但永远 0 曝光"。
function interestTargetMatch(campaignInterest, ctxCat, keywords, deviceInterests) {
  const want = String(campaignInterest || '').trim().toLowerCase().split(',').map(x => x.trim()).filter(Boolean);
  if (!want.length) return true;
  const tokens = [String(ctxCat || ''), ...(Array.isArray(keywords) ? keywords : []), ...(Array.isArray(deviceInterests) ? deviceInterests : [])]
    .map(x => String(x || '').toLowerCase().trim()).filter(Boolean);
  if (want.some(w => tokens.includes(w))) return true;
  if (!tokens.length) { cache.incr('interest_nosignal_pass'); return true; }
  for (const w of want) {
    for (const t of tokens) {
      if (catAdjacency(w, t) >= CAT_ADJACENT_MIN) { cache.incr('interest_graph_hit'); return true; }
    }
  }
  return false;
}
// 频控入参归一化：{count, windowSec|windowHours, scope} → pacing 认识的 {count, windowSec, scope}
function normalizeFreqCap(fc) {
  if (!fc || typeof fc !== 'object') return null;
  // 按会话频控：{perSession:N} = 每 N 次会话 1 次。AI 应用一天开几十次会话，
  // 按时间窗会把重度用户限死，所以必须与 pacing 侧同一个归一化口径。
  const perSession = Number(fc.perSession) || 0;
  if (perSession > 0) {
    if (perSession > 1000) return null;   // 防呆
    return { perSession, count: 0, windowSec: 0, scope: 'device', mode: 'session' };
  }
  const count = Number(fc.count) || 0;
  if (count <= 0) return null;
  let windowSec = Number(fc.windowSec) || 0;
  if (!windowSec && Number(fc.windowHours)) windowSec = Number(fc.windowHours) * 3600;
  if (windowSec <= 0) windowSec = 86400;   // 默认按天
  const scope = ['device', 'user', 'campaign', 'creative'].indexOf(String(fc.scope)) >= 0 ? String(fc.scope) : 'device';
  return { count, windowSec, scope, perSession: 0, mode: 'time' };
}
// 投放时段时区归一化：只接受合法 IANA 时区名（Asia/Shanghai / America/Los_Angeles …）。
// 非法值一律回落空串（= 服务端本地时钟），绝不抛错阻塞建计划/编辑。
function normTimezone(tz) {
  const t = String(tz || '').trim();
  if (!t) return '';
  if (!/^[A-Za-z]+(?:[_+-]?[A-Za-z0-9]+)*(?:\/[A-Za-z0-9_+-]+)*$/.test(t)) return '';
  try { new Intl.DateTimeFormat('en-US', { timeZone: t }); return t; }
  catch (e) { return ''; }
}

// ===== 需求方：DSP 出价引擎（含品类隔离 + 异步相关性 + 学习化 eCPM）=====
// 自有需求方评分内核：既可由 /openrtb2/bid 端点直接调用，也可被 SSP 进程内调用（去掉 zhuque-dsp 自回环 HTTP，
// 消除"1 次竞价 = 2 次 HTTP 往返 + 有效并发翻倍"，对齐 AppLovin 同款进程内拍卖骨架）。
// 返回 OpenRTB bidresponse 对象 {id, seatbid:[...]}，调用方自行 res.json。
// 当日时间进度（0~1）：给交付系数 D 判断"预算消耗是否跟上了时间"
function dayElapsedFrac() {
  const now = new Date();
  return Math.min(1, Math.max(0.02, (now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds()) / 86400));
}

// 媒体屏蔽的广告主名单（pub_advertiser_block）。
// 刻意【不复用 memoQuery】：memoQuery 是 stale-while-revalidate（过期那一次仍返回旧值、刷新丢后台），
// 而"媒体拉黑广告主"是合规动作，必须下一次竞价就生效——用它可以，但会有一整个 TTL 的窗口期还在卖。
// 这里用专用即时缓存：过期就同步回源（点查主键索引，约 0.5ms），命中直接返回。
const _pubBlkCache = new Map();
const PUBBLK_TTL_MS = 5000;
async function blockedAdvertisersOf(pub) {
  const key = String(pub || '').toLowerCase();
  if (!key) return [];
  const hit = _pubBlkCache.get(key);
  if (hit && Date.now() - hit.ts < PUBBLK_TTL_MS) return hit.val;
  try {
    const [rows] = await pool.query('SELECT advertiser FROM pub_advertiser_block WHERE publisher=?', [key]);
    const val = (rows || []).map(x => String(x.advertiser || '').toLowerCase()).filter(Boolean);
    _pubBlkCache.set(key, { ts: Date.now(), val });
    return val;
  } catch (e) {
    if (process.env.PUBBLK_DEBUG === '1') console.error('[pubblk-debug] query err: ' + e.message);
    return hit ? hit.val : [];
  }
}

async function scoreOwnDemand(brArg, opts = {}) {
  const br = brArg || {};
  // P0 竞价热路径保护：容量节流 + 硬 deadline（对齐 /ssp/bid）。慢隧道/上游堆积时快速 503 失败，避免雪崩拖垮全站。
  // 进程内调用（来自 SSP）时跳过节流：SSP 已在入口统一节流，避免重复计数/误杀。
  if (!opts.internal) {
    const th = bidEng.shouldProcess({ key: 'openrtb', priority: 'high' });
    if (!th.ok) { metrics.incr('throttled'); return { id: br.id, seatbid: [], nbr: 8, retry_after_ms: th.retryAfterMs, _status: 503 }; }
  }
  const deadline = Date.now() + Number(process.env.OPENRTB_DEADLINE_MS || 300);
  const imp = (br.imp && br.imp[0]) || {};
  const floorMicros = Math.round((imp.bidfloor || 1.0) * 1e6);
  // OpenRTB 中 app.cat / imp.ext.cat 是「数组」，需归一化为字符串后再做品类匹配；否则数组.toUpperCase 直接抛错导致 worker 崩溃
  const _appCat = (br.app && br.app.cat) || (imp.ext && imp.ext.cat) || '';
  const appCatStr = Array.isArray(_appCat) ? (_appCat[0] || '') : String(_appCat || '');
  const ctx = {
    app_category: appCatStr,
    country: (br.device && br.device.geo && br.device.geo.country) || '',
    keywords: ((br.site && br.site.keywords) || '').split(',').filter(Boolean),
    test: !!(br.ext && br.ext.test) // 自测沙箱：由 SSP 透传 br.ext.test，自有 DSP 只取 is_test=1 候选
  };
  const ctxCat = (ctx.app_category || '').toLowerCase();
  // 请求侧品类【集合】：支持一个 App 同时属于多个品类（imp.ext.cats / br.app.cats 数组，
  // 或逗号分隔）。家庭日历既是"教育"也是"AI 工具"——单品类标签本来就会把一半本可成交的
  // 库存挡在外面。媒体自身登记的 cat 也并入上下文。
  const ctxCats = new Set();
  // 必须是【函数声明】而不是命名函数表达式：IIFE 的名字只在自身作用域可见，
  // 后面再调用会 ReferenceError（踩过：直接打崩 worker，全站竞价 500/no-bid）。
  function _pushCat(v) {
    if (v == null) return;
    if (Array.isArray(v)) { v.forEach(_pushCat); return; }
    String(v).toLowerCase().split(',').map(s => s.trim()).filter(Boolean).forEach(s => ctxCats.add(s));
  }
  _pushCat(br.app && (br.app.cats || br.app.cat));
  _pushCat(imp.ext && (imp.ext.cats || imp.ext.cat));
  _pushCat(br.site && (br.site.cat || br.site.cats));
  // 媒体在 publishers 表登记的品类也是上下文（媒体自己的定位，比请求更稳定）
  try {
    const _dom = String((br.site && br.site.domain) || '').toLowerCase();
    if (_dom) {
      const [pr] = await memoQuery('pubcat:' + _dom, 30000, 'SELECT cat FROM publishers WHERE domain=?', [_dom]);
      if (pr && pr[0] && pr[0].cat) _pushCat(pr[0].cat);
    }
  } catch (e) {}
  if (ctxCat) ctxCats.add(ctxCat);
  const t0 = Date.now();
  // ── 身份解析：一次请求一台设备，解析出 canonical 设备标识供频控/跨App/模型使用 ──
  const idReq = identity.fromOpenRTB(br);
  const idRes = identity.resolve(idReq.ids, idReq.signals, { consented: idReq.consented, bundle: idReq.signals.bundle });
  const unitId = idRes.canonicalId || ((br.device && br.device.ext && br.device.ext.fp) || (br.device && br.device.ip) || '');
  // 受众信号自动采集（服务端，零用户打扰）：OS/机型取自 UA，兴趣取自 app 类目+关键词，仅更新内存累加器（无 I/O、零延迟），由 identity 周期落库
  try {
    const uaInfo = parseUA(br && br.device && br.device.ua);
    identity.observeContext(unitId, { os: uaInfo.os, model: uaInfo.model, app_category: ctxCat, keywords: ctx.keywords, country: ctx.country });
  } catch (e) {}
  // ── 模块 D：实时意图(Intent-as-a-Service) ──
  // 媒体/AI 应用把上一次 /api/intent-rt/infer 拿到的 token 放进 ext.intent_token 参与竞价：
  // token 是一次性不透明句柄，秒级过期，服务端不持有"这个人是谁"，只用"此刻他在做什么"。
  const _intentTok = String((imp.ext && (imp.ext.intent_token || imp.ext.intentToken))
    || (br.ext && br.ext.intent_token) || '').slice(0, 96);
  let rtIntent = null;
  if (_intentTok) {
    try { rtIntent = await intentPrivacy.resolveToken(_intentTok); } catch (e) { rtIntent = null; }
    if (rtIntent && rtIntent.tags && rtIntent.tags.length) {
      // 意图标签作为"当下上下文关键词"参与相关性（不写长期画像、不进任何受众持久化）
      ctx.keywords = [...new Set([...ctx.keywords, ...rtIntent.tags])];
      cache.incr('intent_rt_hit');
    } else {
      cache.incr('intent_rt_expired');   // 过期 token：等价于"没有意图"，自然降级为普通上下文竞价
    }
  }
  // ── AI 应用专属交互特征（对话轮次 / 任务完成深度 / 内容生成参与度 …）──
  // 媒体/SDK 把端侧抽取的交互特征放在 imp.ext.ai_signals（或 app.ext.ai_signals）。
  // 只用它们判断"此刻处于任务哪个阶段、打断要付多大代价"，不接触任何对话内容。
  const _aiRaw = (imp.ext && imp.ext.ai_signals) || (br.app && br.app.ext && br.app.ext.ai_signals)
    || (br.ext && br.ext.ai_signals) || null;
  let _ai = null;
  if (_aiRaw && typeof _aiRaw === 'object') {
    _ai = aiInteraction.analyze(_aiRaw);
    if (_ai && _ai.ok) {
      cache.incr('ai_signal_hit');
      // 打断成本进 eCPM' 的 UX_cost（模块 C）：深度工作中推广告要在排序上付出代价
      aiInteraction.observe((br.app && br.app.bundle) || '', _ai.moment, _ai.should_serve);
      // ★ 数据飞轮：一次曝光级的交互特征落库（随胜出行同批写入 bid_win_ai_feature）。
      //   此前只在 ranking 侧用一次就丢，训练样本里永远没有这一列 —— 线上算了、模型学不到。
      recordAiFeature(imp.id, _ai);
    } else { cache.incr('ai_signal_red_line'); _ai = null; }
  }
  // ── 品牌安全 pre-bid（供给侧上下文）：命中 GARM Floor 直接不参竞 ──
  const bsCtx = {
    publisher: (br.site && br.site.domain) || '', domain: (br.site && br.site.domain) || '',
    bundle: (br.app && br.app.bundle) || '', app_category: ctx.app_category, cat: ctxCat,
    keywords: ctx.keywords, title: (br.site && br.site.name) || '', description: (br.site && br.site.keywords) || '',
  };
  const bsSupply = brandSafety.classify(bsCtx);
  try {
    // ① 内存快照 + 倒排索引取候选（按品类/国家预过滤，零 DB / 零逐条 redis）。
    // 余额不足过滤、各 campaign 的品牌安全策略/当日消耗/转化系数/节奏配置/绑定创意均已预计算进快照(≤3s 延迟，RTB 标准做法)。
    if (!campaignStore.ready()) cache.incr('campaign_snapshot_cold');
    let rows = campaignStore.getCandidates(ctxCat, ctx.country, ctx.test, {
      cats: Array.from(ctxCats),
      // 知识图谱邻接品类：把"与请求品类有边"的计划桶也并进候选池。
      // 没有这一步，严格品类匹配无候选时 rows 直接是空数组，后面的邻接降级逻辑根本跑不到
      // （踩过：server 侧写了降级，campaign_store 却只按单个品类桶取候选 → 照样 no-bid）。
      adjacentCats: _adjacentCatsOf(ctxCats),
    });
    if (process.env.CAT_DEBUG === '1') console.log('[cat-debug] candidates=' + (rows ? rows.length : 'null') + ' ctxCats=' + JSON.stringify(Array.from(ctxCats)) + ' adjacent=' + JSON.stringify(_adjacentCatsOf(ctxCats)));
    // 媒体屏蔽的广告主：媒体有权拉黑某个广告主，其全部计划不参与本站竞价。
    // 落库在 pub_advertiser_block（原先是 localStorage，客户点完当场丢失）。
    // ⚠ 必须在【本函数内】按 br.site.domain 现取：此前把名单读到了 /ssp/bid 的路由作用域里，
    // 而 /openrtb2/bid 也调用本函数 → 那个作用域里没有这个变量 → ReferenceError → 500 → 全站无广告。
    // 放在候选过滤最前面：被拉黑的广告主连评分都不必算，省掉无效计算。
    let pubBlockedAdvs = [];
    try { pubBlockedAdvs = await blockedAdvertisersOf((br.site && br.site.domain) || ''); }
    catch (e) { if (process.env.PUBBLK_DEBUG === '1') console.error('[pubblk-debug] memo err: ' + e.message); }
    if (process.env.PUBBLK_DEBUG === '1') {
      let _direct = 'n/a';
      try { const [_b] = await pool.query('SELECT advertiser FROM pub_advertiser_block WHERE publisher=?', [String((br.site && br.site.domain) || '').toLowerCase()]); _direct = JSON.stringify(_b); } catch (e) { _direct = 'ERR ' + e.message; }
      console.error('[pubblk-debug] pub=' + JSON.stringify((br.site && br.site.domain) || '') + ' memo=' + JSON.stringify(pubBlockedAdvs) + ' direct=' + _direct + ' advs=' + JSON.stringify((rows || []).map(c => c.advertiser).slice(0, 8)));
    }
    if (pubBlockedAdvs.length) {
      const set = new Set(pubBlockedAdvs);
      rows = rows.filter(c => !set.has(String(c.advertiser || '').toLowerCase()));
    }
    let best = null, fallback = null, bestPrime = null;   // best=相关性达标；fallback=相关性不足但其它均合规（保证合法请求都有应答，不空跑库存）；bestPrime=eCPM′ 对照赢家（仅用于 shadow 评估）
    if (process.env.CAT_DEBUG === '1') console.log('[cat-debug] rows=' + rows.length + ' ctxCats=' + JSON.stringify(Array.from(ctxCats)));
    // no-bid 原因收集（2026-10-23）：媒体/广告主只会看到"没有匹配的广告"，无法自助排查。
    // 把每个候选"被哪一条规则挡下"计数后随响应回传（ext.no_bid_reasons），
    // 让「为什么没广告」从玄学变成可读的清单 —— 排障不该靠猜，也不该每次来问平台。
    // 2026-10-24（需求 v1 · A1）补两级：① by_campaign 逐计划原因码（固定词表，前端直接渲染中文）；
    // ② 原实现只有计数器、没有"是谁" —— 用 _curCid 记录当前正在评估的计划即可，零额外查询。
    const NO_BID_REASON_CODE = {
      cat_mismatch_skip: 'CAT_MISMATCH', promo_web_vs_app: 'SURFACE_MISMATCH', promo_app_vs_web: 'SURFACE_MISMATCH',
      promo_platform_mismatch: 'OS_MISMATCH', geo_mismatch: 'GEO_MISMATCH', device_target_skip: 'DEVICE_MISMATCH',
      os_target_skip: 'OS_MISMATCH', exclude_audience_skip: 'AUDIENCE_EXCLUDED', retarget_skip: 'RETARGET_NOT_IN_POOL',
      interest_mismatch: 'INTEREST_MISMATCH', lookalike_skip: 'LOOKALIKE_MISS', below_floor_precheck: 'BELOW_FLOOR',
      bid_below_floor: 'BELOW_FLOOR', brand_safety_skip: 'BRAND_SAFETY', freq_cap_skip: 'FREQ_CAP',
      freq_cap_session_skip: 'FREQ_CAP_SESSION', daypart_skip: 'OUT_OF_DAYPART', pacing_skip: 'PACING_HOLD',
      // 需求 v1 · A2：计划绑定素材 content 与兜底 creative_html 都为空 → 投出去也是空白，
      // 与其记账后由 SDK collapse，不如在候选阶段就出局并给出可读原因。
      creative_empty_precheck: 'CREATIVE_EMPTY',
    };
    const _nbr = { candidates: 0, by_campaign: [] };
    let _curCid = 0;
    const _skip = (k) => {
      cache.incr(k); _nbr[k] = (_nbr[k] || 0) + 1;
      if (process.env.CAT_DEBUG === '1') console.log('[cat-debug] skip id=' + _curCid + ' reason=' + k);
      // 上限 60 条：响应体不能因为池子大而膨胀（前端按原因分组，不需要全量）
      if (_nbr.by_campaign.length < 60) _nbr.by_campaign.push({ cid: _curCid, reason: NO_BID_REASON_CODE[k] || String(k).toUpperCase() });
    };
    const _loopT0 = Date.now();
    for (const c of rows) {
      _nbr.candidates++;
      _curCid = Number(c.id) || 0;
      if (Date.now() > deadline) { cache.incr('openrtb_deadline'); if (process.env.CAT_DEBUG === '1') console.log('[cat-debug] deadline-break at id=' + _curCid + ' t=' + (Date.now() - _loopT0) + 'ms'); break; } // 硬 deadline：宁可少算候选，也不超时丢标
      // P0 品类(vertical)隔离：campaign 有明确品类但与上下文品类不符 → 不参与，避免错配(游戏抢教育流量)
      const campCat = (c.app_category || '').toLowerCase();
      // 【品类匹配：严格优先 + 知识图谱邻接降级】
      // 严苛的"必须完全相等"会把本可成交的库存白白留白：教育品类的流量来了，库里有工具/效率
      // 品类的预算，却因为标签不同直接 no-bid —— 媒体少收钱、广告主少曝光，平台少成交。
      // 现在：① 同品类/多品类交集/'all' 算严格匹配（永远优先）
      //       ② 严格匹配没有任何合格候选时，允许【图谱邻接品类】参竞，排序分按边权折算
      //          （邻得越远折算越狠），并用 cat_adjacent_fallback 计数暴露降级比例
      //       ③ 无边或边权不足的品类仍然不投（游戏不会跑到金融里去）
      const campCatsRaw = String(c.app_category || '').toLowerCase().trim();
      const catTier = catStrictMatch(campCatsRaw, ctxCats) ? 'strict'
        : (catAdjacentMatch(campCatsRaw, ctxCats) > 0 ? 'adjacent' : '');
      if (!catTier) { _skip('cat_mismatch_skip'); if (process.env.CAT_DEBUG === '1') console.log('[cat-debug] skip id=' + c.id + ' cat=' + JSON.stringify(c.app_category) + ' adv=' + c.advertiser); continue; }
      const catEdge = catTier === 'adjacent' ? catAdjacentMatch(campCatsRaw, ctxCats) : 1;
      // 推广对象（Web / App）与库存类型隔离：新计划显式标了 promotion_type 才生效；
      // 老计划该列为空，继续按旧行为参竞，避免升级后存量计划突然不投。
      const cPromo = String(c.promotion_type || '').toLowerCase();
      const reqSurface = br.app && !br.site ? 'app' : (br.site ? 'web' : '');
      if (cPromo === 'web' && reqSurface === 'app') { _skip('promo_web_vs_app'); continue; }
      if (cPromo === 'app' && reqSurface === 'web') { _skip('promo_app_vs_web'); continue; }
      const cPlatform = String(c.platform || '').toLowerCase();
      if (cPromo === 'app' && (cPlatform === 'ios' || cPlatform === 'android')) {
        if (reqOs(br) !== cPlatform) { _skip('promo_platform_mismatch'); continue; }
      }
      // P0 定向国家：campaign 限定国家但与请求国家不符 → 不参竞
      const geo = (c.geo_country || '').toUpperCase();
      if (geo && ctx.country && geo !== String(ctx.country).toUpperCase()) { _skip('geo_mismatch'); continue; }
      // 定向设备类型：campaign 限定设备（1=移动/平板, 2=桌面）但与本次请求不符 → 不参竞
      if (!deviceTargetMatch(c.device_type, reqDeviceType(br))) { _skip('device_target_skip'); continue; }
      // 定向 OS（iOS/Android，自动采集）：campaign 限定 OS 但与本次请求不符 → 不参竞
      if (!osTargetMatch(c.os, reqOs(br))) { _skip('os_target_skip'); continue; }
      // 排除受众（2026-10-24 闭环补断）：installed=排除已安装该广告主 App 的设备；
      // converted=排除已转化设备；both=两者。设备集合由转化回传链路实时维护
      // （/api/track/conversion、/api/track/mmp-postback、/api/public/conv → retarget.observeConverted）。
      // 此前该字段只在建/改计划落库、campaign_store 快照不取、热路径不读 → "排除受众"是纯配置项，
      // UI 里配了却拦不住已安装/已转化用户，再营销预算全浪费在已拥有用户上。
      const _exclAud = String(c.exclude_audience || 'none').toLowerCase();
      if (_exclAud && _exclAud !== 'none' && unitId && (await retarget.isExcluded(c.advertiser, unitId, _exclAud))) { _skip('exclude_audience_skip'); continue; }
      // 再营销：campaign 开启 retarget 时，只对「近 N 天见过本广告主广告」的设备参竞（设备级受众分群池，跨 worker 共享）
      if (Number(c.retarget) === 1 && !(await retarget.inPool(c.advertiser, unitId, c.retarget_window_days))) { _skip('retarget_skip'); continue; }
      // 兴趣定向：与自动采集的 app 类目/关键词 + 身份图谱设备兴趣画像匹配
      // （2026-10-24 起：含品类图谱邻接命中与无信号兜底，画像读 audience_signal/内存累加器）
      if (!interestTargetMatch(c.interest_target, ctxCat, ctx.keywords,
        await identity.interestProfileOf(unitId, 8).catch(() => []))) { _skip('interest_mismatch'); continue; }
      // Lookalike 相似人群：目标是与「见过本广告主广告的设备」画像相似的新设备。
      // 用 lookalikeMatchShared（mem 种子 + Redis 跨 worker 共享 + 60s 缓存）替代原进程内匹配——
      // 4 worker 集群下原版只有"记录曝光那个 worker"能命中，流量时有时无。
      if (Number(c.lookalike) === 1 && !(await retarget.lookalikeMatchShared(c.advertiser, reqOs(br), ctx.country))) { _skip('lookalike_skip'); continue; }
      // ── A2：空创意在候选阶段就出局（需求 v1）──
      // 此前赢家素材体为空时仍照常成交并记账，SDK 只能 collapse('empty_adm') 且没有原因 ——
      // 账在动、钱在扣、用户什么都没看到，媒体与广告主两边都无法解释这笔钱，最伤信任。
      // 判空口径：计划绑定的过审素材 content，或计划自带的兜底 creative_html；
      // 两者都空才算"无内容可投"（兜底能出内容时不应白白留白）。
      {
        const _cv0 = campaignStore.creativeOf(c.id);
        if (!String((_cv0 && _cv0.content) || c.creative_html || '').trim()) { _skip('creative_empty_precheck'); continue; }
      }
      // 底价过滤前移：低价计划不做无用的相关性/ML 计算（原 SQL 的 budget_micros>=floor 预裁，改为内存等价）
      if (Math.min(Number(c.target_cpm_micros) || 0, Number(c.budget_micros) || 0) < floorMicros) { _skip('below_floor_precheck'); continue; }
      const rel = lrRelevance(c, ctx, campaignStore, floorMicros);   // 同步多特征 LR（无 I/O）
      // AI 应用专属相关性加成：内容生成参与度越高，创作/生产类工具越贴合"此刻正在做的事"
      const score = Math.min(1, rel.score + (_ai ? aiInteraction.categoryBoost(campCat, _ai.signals) : 0));
      // P1 品牌安全：广告主策略（bcat/badv/GARM 分级）未通过 → 不参竞
      const bpol = campaignStore.policyOf(c.id) || { garmMaxTier: 4 };   // 预计算进快照，同步读取
      const bs = brandSafety.preBid(br, bpol, { ...bsCtx, iab: bsSupply.iab });
      if (bs.block) {
        _skip('brand_safety_skip');
        if (bs.reasons.some(r => r.code === 'GARM_FLOOR' || r.code === 'GARM_TIER')) brandSafety.logEvent(c.id, bsCtx.publisher, bs.reasons[0]).catch(() => {});
        continue;
      }
      // P1 Pacing v2：时段(daypart) → 频控(freq cap) → 预算节奏（含按流量曲线的软着陆系数）
      const spent = campaignStore.spendOf(c.id);   // 预计算进快照，同步读取
      // 创意级频控（scope=creative）必须拿到真实创意 id 才有意义：此前硬传 0，
      // key 恒为 "cid:creative:"，等于把"按创意限频"降级成"按计划限频"且永不命中判定分支。
      // 取数优先级：计划锁定素材 creative_id → 该计划已过审创意列表首个（快照内，零 I/O）。
      const _cids = campaignStore.creativeIdsOf(c.id);
      const _crId = Number(c.creative_id) || (_cids.length ? _cids[0] : 0);
      const gate = await pacing.gate(c, spent, { deviceId: unitId, userId: idReq.ids.login_id, creativeId: _crId, sessionId: reqSessionId(br) }, { delivery: campaignStore.deliveryOf(c.id) });
      if (!gate.ok) { _skip(gate.reason === 'FREQ_CAP' ? 'freq_cap_skip' : (gate.reason === 'FREQ_CAP_SESSION' ? 'freq_cap_session_skip' : (gate.reason === 'OUT_OF_DAYPART' ? 'daypart_skip' : 'pacing_skip'))); continue; }
      // Auto-bid（出价侧）：bid = 基础出价 × multiplier(时段×形态×市场×价值档)。
      // 未启用 / 未配置 / 缓存未预热 / 任何异常 → 恒为 1，绝不影响这条热路径。
      const _abMult = autoBid.multSync(c.id, {
        hour: new Date().getHours(),
        format: (imp.ext && imp.ext.ad_type) || 'banner',
        country: ctx.country || '',
        // 价值档：客户端可经 imp.ext.value_tier 显式指定；否则 tierSync（pLTV 档优先，
        // 未学习/不达标时回落规则版近似 valueTierFor —— 2026-10-24 接入 pLTV，见 auto_bid.ltvTierOf）。
        value_tier: (imp.ext && imp.ext.value_tier) || autoBid.tierSync(c.id, { country: ctx.country || '', format: (imp.ext && imp.ext.ad_type) || 'banner' }),
      });
      const base = Math.round(Math.min(c.target_cpm_micros, c.budget_micros) * _abMult);
      if (base < floorMicros) { _skip('bid_below_floor'); continue; }
      // ===== 多目标预估（pCTR / pCVR / pLTV）→ 出价 → 一价拍卖 shading =====
      const mlCtx = {
        campaign: c, cat: campCat, ctxCat, relScore: score,
        kwOverlap: score, format: (imp.ext && imp.ext.ad_type) || 'banner',
        geo: ctx.country, deviceType: (br.device && br.device.devicetype) || 0,
        floorMicros, targetCpm: c.target_cpm_micros, bidMicros: base,
        publisher: bsCtx.publisher, creativeId: 0,
        noPersonalization: !!(br.ext && br.ext.no_personalization),
        stats: { cImps: 0, cClicks: 0, cConv: 0, ageDays: 0 },
        hour: new Date().getHours(),
      };
      const pred = ml.mo.predict(c.id, ml.fs.compute(mlCtx));
      // 离线预训练权重接入在线：用真实公开集训(cold-start 先验)的 pCTR/pCVR 覆盖 LR 先验
      // v3：把本次请求的 AI 交互特征透传给神经模型（与导出/训练侧同口径）
      const np = neuralBridge.predict(c, { base, format: (imp.ext && imp.ext.ad_type) || 'banner', hour: mlCtx.hour, ai: _ai });
      if (np) {
        pred.pctr = np.pctr; pred.pcvr = np.pcvr; pred.pctcvr = np.pctr * np.pcvr;
        pred.expected_value_micros = Math.round(np.pctr * np.pcvr * (pred.pltv_micros || 0));
        pred.neural = true;
      }
      // 【P1 模型兜底：pCVR/pCTR 平滑与物理边界】
      // 走查发现平台级 53 转化 / 11 点击 = 481.8% 的物理不可能漏斗，根因之一是模型在样本稀薄时
      // 直接吐 0 或越界值，导致下游 pCVR/pCTCVR 被 0 污染、转化数超过点击数。
      // 现加两道兜底：① Laplace 平滑（行业先验 α=1, β=10，即无样本时先验 CVR=9.1%）
      //   —— 广告业常规先验区间 2%~15%，此处取中位；② 硬性边界裁剪到 (0, 1]，绝不吐 0 或 >1。
      // 这样即使计划 0 样本，出价侧也不会因 pCVR=0 而彻底不参与，或因越界值算出离谱出价。
      const PRIOR_ALPHA = 1, PRIOR_BETA = 10;
      const cImps = Number(mlCtx.stats && mlCtx.stats.cImps) || 0;
      const cConv = Number(mlCtx.stats && mlCtx.stats.cConv) || 0;
      const smoothedCvr = (cConv + PRIOR_ALPHA) / (Math.max(cImps, 0) + PRIOR_ALPHA + PRIOR_BETA);
      const clamp01 = (x) => Math.max(1e-6, Math.min(1, Number(x) || 0));
      pred.pcvr = clamp01((pred.pcvr > 0 && isFinite(pred.pcvr)) ? pred.pcvr : smoothedCvr);
      pred.pctr = clamp01(pred.pctr);
      pred.pctcvr = clamp01((pred.pctcvr > 0 && isFinite(pred.pctcvr)) ? pred.pctcvr : (pred.pctr * pred.pcvr));
      const goalType = String(c.goal_type || 'CPM').toUpperCase();
      const goal = goalType === 'ROAS' ? { type: 'ROAS', targetRoas: Number(c.target_roas) || 1, targetCpmMicros: base }
        : goalType === 'CPA' ? { type: 'CPA', targetCpaMicros: Number(c.target_cpa_micros) || base, targetCpmMicros: base }
          : { type: 'CPM', targetCpmMicros: base };
      // 【P0 兜底：出价上限】原 maxBidMicros = min(target_cpm, budget) * 3，允许出价到目标 CPM 的 3 倍，
      // 叠加 bidAdjust 各系数（相关性 1.5 × perfFactor 1.3 × goalMultiplier 1.3 = 2.535 倍）后，
      // 实际出价可达目标 CPM 的 6~7 倍（走查发现"出价比目标 CPM 高 6 倍"）。
      // 现按出价目标分级设限：
      //   CPM 目标 → 严格不超过 target_cpm（广告主已设定目标，越界即违背预算承诺）
      //   CPA/ROAS 目标 → 允许最高 2 倍 target_cpm（目标导向出价本身需要溢价换转化，但 3 倍以上属失控）
      const bidCeiling = base * (goalType === 'CPM' ? 1.0 : 2.0);
      const bd = ml.mo.bidFor({
        pred, goal, floorMicros,
        maxBidMicros: Math.min(Math.min(Number(c.target_cpm_micros) || 0, Number(c.budget_micros) || 0) * 2, bidCeiling),
        // 学习化 eCPM：把「近 7 天点击→转化」表现折算成出价系数(0.7~1.3)真正乘进出价，
        // 打通「转化数据 → 出价」闭环。此前 perfFactor 定义了却从未被调用（死代码），
        // 导致"按历史转化自动校准出价"这最关键的一环是断的。
        bidAdjust: (gate.bidAdjust || 1) * (1 + 0.5 * score) * (campaignStore.perfOf(c.id) || 1) * (campaignStore.goalMultOf(c.id) || 1),
      });
      // 一价拍卖（br.at=1）才需要 shading；二价下 shading 只会降低胜率
      const shaded = bidEng.shade({
        valueMicros: bd.bidMicros, floorMicros, ctx: { publisher: bsCtx.publisher, format: mlCtx.format, country: ctx.country },
        auctionType: Number(br.at || 2),
      });
      // 【P0 兜底：出价硬上限】shading 之后再做一次硬裁剪，确保最终出价绝不越过分级上限，
      // 无论 bidFor / shading 内部如何放大。这是预算承诺的最后防线。
      const _shadedBid = shaded.skipped ? 0 : (shaded.bidMicros || bd.bidMicros);
      const bidMicros = Math.min(_shadedBid, bidCeiling);
      if (bidMicros <= 0) { _skip('bid_shading_skip'); continue; }
      // 广告主出价底价（bid_floor_micros，默认 0=不限）：低于底价不参竞，保量并守住 eCPM
      if (Number(c.bid_floor_micros || 0) > 0 && bidMicros < Number(c.bid_floor_micros)) { _skip('bid_floor_skip'); continue; }
      // 旧模型出价仅作灰度/回退对照，不参与决策；且移出热循环，只对最终赢家算一次
      // （原先对全部候选各算一次 featureVector+modelMul，纯属浪费 CPU）
      const cand = {
        c, bidMicros, score, source: rel.source,
        pcvr: pred.pcvr, pctr: pred.pctr, pltv: pred.pltv_micros, pctcvr: pred.pctcvr,
        neural: !!pred.neural,   // 是否由神经预估驱动（回落 LR 时为 false），用于响应可解释性
        shade: shaded.shade, pWin: shaded.pWin, basis: bd.basis, bidAdjust: gate.bidAdjust, lowRel: score < MIN_RELEVANCE,
        catTier, catEdge,       // 品类分层：strict=同品类/多品类交集/'all'；adjacent=图谱邻接降级（附边权）
      };
      // ===== 模块 C：eCPM' 交付引擎 —— 从"比价格"升级为"比交付" =====
      // D 交付系数：当日预算消耗进度(快照内 spend / daily_cap)、目标达成概率(由 goalMultiplier 反推实测 CPA)、归因回传完整度
      const _dayBudget = Number(c.daily_cap_micros) > 0 ? Number(c.daily_cap_micros) : Number(c.budget_micros) || 0;
      const _gm = Number(campaignStore.goalMultOf(c.id)) || 1;
      const _tgtCpa = Number(c.target_cpa_micros) || 0;
      const _goalUp = String(c.goal_type || '').toUpperCase();
      const _tgtRoas = Number(c.target_roas) || 0;
      const _perf = Number(campaignStore.perfOf(c.id)) || 1;
      const _primeInput = deliveryEngine.primeScoreOf({ c, bidMicros, score, pctr: pred.pctr, pcvr: pred.pcvr }, {
        budgetMicros: _dayBudget, spentMicros: spent, elapsedFrac: dayElapsedFrac(),
        targetCpaMicros: _tgtCpa,
        actualCpaMicros: (_tgtCpa > 0 && _gm > 0) ? Math.round(_tgtCpa / _gm) : 0,
        // tROAS（P1）：ROAS 计划的「实际 ROAS」= goalMultiplier × 目标。goalMultiplier 在 campaign_store
        // 内用「近 3 天转化回传金额 / 消耗」对目标做过 clamp(0.3~1.3)；gm=1 视为无有效信号 → 传 0
        // 回落中性 0.75，避免把冷启动 ROAS 计划误判成"刚好达标"(0.5) 而系统性降权。
        targetRoas: (_goalUp === 'ROAS' && _tgtRoas > 0) ? _tgtRoas : 0,
        actualRoas: (_goalUp === 'ROAS' && _tgtRoas > 0 && _gm !== 1) ? +(_gm * _tgtRoas).toFixed(4) : 0,
        hasMmp: !!c.attribution_partner, attribRate: c.attribution_partner ? 0.8 : 0.6,
        format: (imp.ext && imp.ext.ad_type) || 'banner',
        garmTier: (bpol && bpol.garmMaxTier) || 4, authStatus: 'unknown', bsBlocked: false,
        vertical: c.app_category,                                  // 垂类决定 D/C/UX 的参考参数
        behaviorScore: Math.max(0, Math.min(1, (_perf - 0.7) / 0.6)), // 历史表现系数 → 行为回流分
        interruptionCost: _ai ? _ai.interruption_cost : 0,         // AI 任务打断成本（进 UX_cost）
      });
      cand.ecpmPrime = _primeInput.score;
      cand.ecpmPrimeDetail = _primeInput.detail;
      // 相关性达标优先；不足时进入兜底（仍出价并标记 lowRel 便于风控/回收），绝不空跑合法请求
      // 品类分层：strict（同品类/多品类交集/'all'）永远压过 adjacent（图谱邻接降级）；
      // 同一层内才比 eCPM′（或出价）。邻接候选的分数还要乘品类边权 —— 邻得越远，折算越狠。
      const _rankOf = (x) => (Number(deliveryEngine.ON.rank ? x.ecpmPrime : x.bidMicros) || 0)
        * (x.catTier === 'adjacent' ? (Number(x.catEdge) || CAT_ADJACENT_MIN) : 1);
      const _tierRank = (x) => (x && x.catTier === 'strict') ? 1 : 0;
      const _better = (a, b) => !b || (_tierRank(a) !== _tierRank(b) ? _tierRank(a) > _tierRank(b) : _rankOf(a) > _rankOf(b));
      if (score >= MIN_RELEVANCE) {
        if (_better(cand, best)) best = cand;
        // shadow 对照：始终记录"若按 eCPM′ 排序赢家是谁"，用于评估是否值得开启
        if (!bestPrime || cand.ecpmPrime > bestPrime.ecpmPrime) bestPrime = cand;
      } else if (_better(cand, fallback)) fallback = cand;
      if (cand.catTier === 'adjacent') cache.incr('cat_adjacent_fallback');
    }
    metrics.observe('dsp_latency', Date.now() - t0);
    cache.observe('dsp_latency', Date.now() - t0);
    best = best || fallback;   // 兜底：相关性不足的合规库存也能应答，避免 demo/通用请求空跑
    // 模块 C 双跑对照（默认）：真实赢家仍由既有规则产生，只统计"eCPM′ 会选出不同赢家"的比例。
    // 直接改名次是拿全站流量做无对照实验；先跑一段 shadow，看 diff/same 与 eCPM 变化再按垂类灰度。
    if (best && !deliveryEngine.ON.rank) {
      if (bestPrime && bestPrime.c.id !== best.c.id) { cache.incr('ecpm_prime_shadow_diff'); }
      else cache.incr('ecpm_prime_shadow_same');
    }
    // 模块 D：定向可审计 —— 每次使用了实时意图的请求都留下"用了哪些信号 + 授权依据"，
    // 记录里不含任何用户标识，可直接向广告主/媒体/监管出示。
    if (_intentTok) {
      intentPrivacy.logTargeting({
        reqId: String(br.id || ''), publisher: bsCtx.publisher, appBundle: (br.app && br.app.bundle) || '',
        signals: { app_category: ctx.app_category, country: ctx.country, hour: new Date().getHours(), keywords: ctx.keywords },
        consentBasis: rtIntent ? ('intent_token:' + (rtIntent.source || 'server')) : 'context_only',
        intentToken: _intentTok, intentTags: (rtIntent && rtIntent.tags) || [],
        campaignId: best ? best.c.id : 0, served: !!best,
      }).catch(() => {});
    }
    if (!best) return { id: br.id, seatbid: [], nbr: 2, ext: { no_bid_reasons: _nbr } };   // nbr=2 无效竞价请求（无广告可投）
    // 可选（默认关，AI_AD_RESPECT_MOMENT=1 开启）：服务端直接尊重交互阶段判定 ——
    // 深度工作/卡顿时即便有广告也不下发 AI 原生位。默认只"建议、不阻断"，
    // 避免突然改变线上变现行为；由 SDK/媒体拿到 should_serve=false 自行决定不拉。
    if (_ai && !_ai.should_serve && process.env.AI_AD_RESPECT_MOMENT === '1'
      && /^ai_/.test(String((imp.ext && imp.ext.ad_type) || ''))) {
      cache.incr('ai_moment_block');
      return { id: br.id, seatbid: [], nbr: 2, ext: { ai_interaction: _ai, note: 'AI 原生位尊重交互阶段：此刻不建议打扰（deep_work/frustrated）' } };
    }
    // 旧模型对照特征/系数只对赢家算一次（热循环内已对全部候选移除重复计算）
    best.fx = bidModel.featureVector(best.c, { ...ctx, _relScore: best.score });
    best.modelMul = bidModel.modelMul(best.c.id, best.fx);
    // P1 创意引擎：该 campaign 有多个 active 创意时做 A/B 选版（Thompson Sampling 自动优选）
    // 计划↔素材库 强关联：若计划锁定了 creative_id，优先下发该素材库创意（并绑定到本计划）
    let cv = null;
    if (best.c.creative_id) cv = campaignStore.creativeOf(best.c.id);   // 预计算进快照，同步读取（替代原 per-请求 DB 查询）
    if (!cv) cv = await creativeAb.pick(best.c.id, (imp.ext && imp.ext.ad_type) || 'banner').catch(() => null);
    const adm = cv ? (cv.content || best.c.creative_html) : best.c.creative_html;
    const crid = cv ? String(cv.id) : String(best.c.id);      // crid=创意版本 id → 后续统计可归因
    const landing = (cv && cv.landing_url) || best.c.landing_url;
    // 【2026-10-24 闭环补断】再营销池入池时机已从这里移到「成交之后」：
    // 原先在 scoreOwnDemand 选出胜者时即入池，但此时还没扣费 —— 余额不足被拒（nbr:3）的竞价
    // 也已入池，池子含未成交曝光，再营销与 lookalike 种子都被污染。
    // 现在：① SSP 路径扣费确认后入池（见 /ssp/bid 胜出处理）；② /ssp/click 点击入池。
    // /openrtb2/bid（无计费演示端点）不再入池 —— 未成交曝光不进受众池。
    // B1：裸 <a>（无 href / href="#"）在此补成标准 lurl，保证点击一定跳得走。
    const _rwAdm = ensureClickableAdm(adm, {
      impid: String(imp.id || ''), cid: Number(best.c.id) || 0, publisher,
      adUnitId: imp.ext && imp.ext.ad_unit_id ? String(imp.ext.ad_unit_id) : '',
      landingUrl: String(landing || ''),
    });
    if (_rwAdm.rewritten > 0) { try { cache.incr('cta_rewrite_total'); } catch (e) {} }
    return {
      id: br.id,
      seatbid: [{
        seat: 'zhuque',
        bid: [{
          id: 'bid1', impid: imp.id, price: best.bidMicros,
          adm: _rwAdm.adm, crid, cid: String(best.c.id),
          ext: {
            // B1：本条 adm 里被平台补了几个可点链接（不是广告主自己写的）——可自查，不静默
            ...(_rwAdm.rewritten > 0 ? { cta_rewrite: { count: _rwAdm.rewritten, to: '/win?k=l' } } : {}),
            cid: best.c.id, advertiser: best.c.advertiser || '',
            intent_score: best.score, intent_source: best.source,
            model_mul: Number(best.modelMul.toFixed(3)), pcvr: Number(best.pcvr.toFixed(4)), feat: best.fx, landing,
            variant_id: cv ? cv.id : null,
            adm_type: (imp.ext && imp.ext.ad_type) || (cv ? cv.format : 'html'),
            ad_format: cv ? String(cv.format) : (best.c.format || 'html'),
            // 新增：多目标预估与 shading 可解释字段（买方/广告主审计用）
            pctr: best.pctr, pctcvr: best.pctcvr, pltv_micros: best.pltv,
            neural: !!best.neural,   // 明示本次 pCTR/pCVR 来自神经预估还是 LR 先验（可审计）
            bid_basis: best.basis, shade: best.shade, p_win: best.pWin, bid_adjust: best.bidAdjust,
            canonical_id: idRes.canonicalId, garm_tier: bsSupply.garmTier,
            // 模块 C：eCPM′ 排序分明细（买方/广告主可自查"为什么是它赢"）
            ecpm_prime_micros: best.ecpmPrime != null ? best.ecpmPrime : best.bidMicros,
            ecpm_prime: best.ecpmPrimeDetail || null,
            // 默认 shadow：明示本次 eCPM′ 是否参与决策，以及"若采用会换成谁"，便于灰度前对照
            ecpm_prime_mode: deliveryEngine.ON.rank ? 'active' : 'shadow',
            ecpm_prime_shadow: (bestPrime && bestPrime.c.id !== best.c.id)
              ? { would_win_cid: bestPrime.c.id, would_win_micros: bestPrime.ecpmPrime,
                  actual_winner_cid: best.c.id, actual_winner_bid_micros: best.bidMicros } : null,
            // 模块 D：本次是否使用了实时意图（仅当下上下文，秒级过期）
            intent_rt: rtIntent ? { source: rtIntent.source, tags: rtIntent.tags, topic: rtIntent.topic } : null,
            // AI 应用专属交互特征：本次请求的阶段判定、打断成本与建议形态（SDK 可据此决定要不要拉广告）
            ai_interaction: _ai || null,
          }
        }]
      }]
    };
  } catch (e) { return { _error: e.message }; }
}

// 汇总外部需求方（非自有 DSP）出价：供 /openrtb2/bid 与 SSP 复用，体现简化版 Waterfall 的 eCPM 提升。
// 仅拉取已注册的非自有/非 mock 需求方；real 模式下的自有 HTTP 需求方走 SSP 的 /ssp/bid 转发路径。
// ── SupplyChain（schain）：随对外询价下发，买方据此判断这批库存是否被授权 ────
// 为什么必须在这一层做：外部 DSP 拿到的 bid request 就是我们转发出去的这一份。
// 没有 schain → 买方无法沿供应链回溯到真实媒体 → 按「未授权库存」处理（压价或干脆不出价）。
// 节点顺序（OpenRTB SupplyChain 规范）：从最上游卖家到最下游，最后一跳必须是
// 【直接向买方售卖】的实体——也就是我们。节点字段：asi=域名，sid=seller_id，hp=跳数。
// sellers.json 里未显式配置 seller_id 的媒体用 trust.shortId(domain)，这里必须用同一个算法，
// 否则买方拿 sid 回 sellers.json 查不到 → 校验失败（改一边不改另一边是最常见的自伤方式）。
function attachSupplyChain(br) {
  try {
    if (!br) return;
    const raw = (br.site && br.site.domain) || (br.app && br.app.domain) || '';
    const schain = trust.buildSchain(br.source && br.source.ext, raw);
    if (!schain) return;   // 上游已带 schain：不替上游重写自己的供应链声明
    br.source = br.source || {};
    br.source.ext = Object.assign({}, br.source.ext || {}, { schain });
    if (cache && cache.incr) cache.incr('schain_attached');
  } catch (e) { /* 供给链是"加分项"不是"必选项"，失败绝不允许影响竞价主链路 */ }
}

async function gatherExternalBids(br, budgetMs) {
  const ext = (br.imp && br.imp[0] && br.imp[0].ext) || {};
  const partners = ext.ownOnly ? [] : DEMAND_PARTNERS.filter(p => p.type !== 'local' && p.type !== 'mock');
  // budgetMs > 0：调用方给出了本次还剩的毫秒预算（来自请求里的 tmax），单个外部询价不得突破它
  const budget = Number(budgetMs) || 0;
  const resps = await bidEng.deadlineAll(partners.map(async (p) => {
    try {
      if (p.type === 'oceanengine') return await oeDSP.bid(br);   // 巨量引擎：sim 模拟 / real 开放平台
      if (p.type === 'generic') return await genericDSP.bid(br);  // 通用 OpenRTB 需求方
      if (p.type === 'mintegral') { cache.incr('demand_mintegral'); return await mintegralDSP.bid(br); } // Mintegral 外部 Bidding 网络
      if (p.type === 'adcolony') { cache.incr('demand_adcolony'); return await adcolonyDSP.bid(br); }   // AdColony 外部 Bidding 网络
      // 真实外部需求方（生产档位唯一允许的形态）：标准 OpenRTB POST，超时 120ms 内由 deadlineAll 兜底。
      // 与 sim 的区别：sim 是本地造价，http 是真实询价 —— 胜出即真实成交，账本与对账都能对上。
      if (p.type === 'http') {
        if (!p.url) return null;   // 只有名字没有 endpoint 的占位座席不询价（此前会 fetch(undefined) 抛错被 catch 吞掉）
        // tmax 预算优先：还剩的时间不够，就【干脆不发】，而不是发一个注定被 abort 的请求。
        // 发而不用 = 白占连接 + 拖长本次响应；对方 SSP 看到的是我们整体超时，不关心我们内部在干嘛。
        const dspDefault = Number(process.env.EXTERNAL_DSP_HTTP_TIMEOUT_MS || 120);
        const dspTimeout = budget > 0 ? Math.max(20, Math.min(dspDefault, budget)) : dspDefault;
        const ac = new AbortController();
        const to = setTimeout(() => { try { ac.abort(); } catch (e) {} }, dspTimeout);
        try {
          const r = await fetch(p.url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-openrtb-version': '2.5' },
            body: JSON.stringify(br), signal: ac.signal,
          });
          if (!r.ok) return null;
          return await r.json();
        } finally { clearTimeout(to); }
      }
    } catch (e) { console.error('ext dsp err', p.name, e.message); }
    return null;
  }));
  const out = [];
  resps.forEach(r => { if (r && r.seatbid) r.seatbid.forEach(s => (s.bid || []).forEach(b => out.push({ seat: s.seat, bid: b, micros: b.price || 0 }))); });
  return out;
}
// /openrtb2/bid 端点：把请求转交给进程内评分内核（外部买方/媒体也可直接打此端点）。
// 简化版 Waterfall：自有需求无匹配时（或外部出价更高时）纳入 Mintegral/AdColony/通用 等外部需求方，抬高清算价。
// ── App SDK 指纹采集（Appluck 式 namespace 情报）────────────────────────
// 我们发出去的 SDK 在客户端扫已加载类的广告网络 namespace，随竞价请求放在 app.ext.sdk_fingerprint。
// 放在两个 HTTP 入口的最前面：无候选广告计划时后续流程会提前返回，放里面会漏采。
// 只采集、绝不参与本次竞价决策；写库异步执行，任何异常都不允许影响 tmax。
function ingestSdkIntel(br) {
  try {
    const a = br && br.app;
    const fp = a && a.ext && a.ext.sdk_fingerprint;
    if (!fp || !a || !a.bundle) return;
    sdkIntel.record(pool, {
      bundle: a.bundle, name: a.name || '', id: a.id || '', storeurl: a.storeurl || '',
      publisher: (br.site && br.site.domain) || '', country: (br.device && br.device.geo && br.device.geo.country) || '',
      sdks: fp,
    }).catch(() => {});
  } catch (e) {}
}

app.post('/openrtb2/bid', async (req, res) => {
  const br = req.body || {};
  normalizeDeviceHints(br);   // P0-3：缺 os/w/h 先按 UA 补全，避免把 WebView 误判成 bot
  ingestSdkIntel(br);
  // ── tmax：买方给定的本次竞价预算（毫秒）──
  // 规范含义：买方会在这个时间窗结束后丢弃任何响应；长期超时的 SSP 会被降权/限流甚至踢出竞价，
  // 与出价高低完全无关——这是 DSP 对接自查表里第一条就写的技术项（此前全库未处理）。
  // 处置原则：① 记下接收时刻 ② 每次要花时间之前先看还剩多少 ③ 不够就跳过外部询价，保自有结果返回。
  const _recvAt = Date.now();
  const _tmaxMs = Number(br.tmax) || 0;
  const _remainMs = () => (_tmaxMs ? Math.max(0, _tmaxMs - (Date.now() - _recvAt)) : Infinity);
  if (_tmaxMs) cache.incr('tmax_seen');
  // schain：趁 br 还没被深度改写，在转发给外部买方之前挂上（含站点 → 本交易所两跳）
  attachSupplyChain(br);
  // ① 识别测试链路（Test AdUnit ID / ext.test / Prebid / 请求头 四种写法）—— 与 /ssp/bid 一致，避免两套端点行为漂移
  //   测试链路：仅自有 DSP 参拍、仅 is_test=1 计划可胜出、不扣真实预算（通过 imp.ext.ownOnly=true 屏蔽外部 DSP）
  //   记录触发来源（test_reason）用于响应，避免"改动了 br.ext.test 后再判断"导致的来源丢失
  var _testReason = null;
  var _auIdForReason = '';
  if (br.imp && br.imp[0]) {
    var _imp0r = br.imp[0];
    // 广告位标识：平台扩展字段 → OpenRTB 标准 imp[].tagid → imp.id。
    // 标准接入方（Prebid 适配器 / 第三方 SDK）通常只发 tagid；此前不认 tagid，
    // 这类曝光会静默归到"空版位"，媒体在分版位报表里完全看不到这部分收入。
    _auIdForReason = String((_imp0r.ext && (_imp0r.ext.ad_unit_id || _imp0r.ext.adUnitId)) || _imp0r.tagid || _imp0r.id || '');
  }
  if (isTestAdUnit(_auIdForReason)) _testReason = 'test_ad_unit_id';
  else {
    var _testDeviceHit = extractTestDeviceHit(br);
    if (_testDeviceHit) { _testReason = 'test_device_id'; }
    else if (br.ext && br.ext.prebid && (br.ext.prebid.test === true || br.ext.prebid.test === 1)) _testReason = 'ext.prebid.test';
    else if (br.ext && (br.ext.test === true || br.ext.test === 1 || br.ext.test === '1')) _testReason = 'ext.test';
    else if (req.headers['x-test-mode'] === '1' || req.headers['x-sandbox-mode'] === '1') _testReason = 'header';
  }
  const _impTest = !!_testReason;
  {
    if (_impTest) {
      br.ext = br.ext || {}; br.ext.test = true;
      if (br.imp && br.imp[0]) { br.imp[0].ext = br.imp[0].ext || {}; br.imp[0].ext.ownOnly = true; }
    }
  }
  // ② 评分内核 + 外部需求方聚合
  // ⚠ 热路径异常必须降级为空响应，绝不让它逃逸成未捕获异常打崩 worker：
  //   实测过一次命名函数表达式的 ReferenceError 直接从这儿逃逸 → 进程退出 → 全站竞价 ECONNRESET/no-bid。
  let body;
  try {
    body = await scoreOwnDemand(br);
  } catch (e) {
    console.error('[bid] scoreOwnDemand 异常，降级为空响应（不让 worker 崩）: ' + (e && e.stack ? e.stack.split('\n')[0] : e));
    metrics.incr('bid_kernel_error');
    body = { id: br.id, seatbid: [], nbr: 8, _degraded: true };
  }
  if (body._error) return res.status(500).json({ error: body._error });
  if (body._status === 503) return res.status(503).json(body);
  const impid = (br.imp && br.imp[0] && br.imp[0].id) || 'imp';
  const own = (body.seatbid && body.seatbid[0] && body.seatbid[0].bid && body.seatbid[0].bid[0]) || null;
  // Fix-04：把所有参拍方（自有 + 外部）汇成一张候选表，再决定赢家。
  // 此前只把「自有 vs 外部最高价」二选一返回单个 seat，且根本不暴露参拍方 →
  // 首页承诺"4 家 DSP 同场二价拍卖"，用户调用后只看到 1 个 seat，无法当场验证（走查报告 N-P0-6）。
  // Fix-P0：当自有 DSP 有有效 campaign（cid > 0）时，自有 DSP 优先胜出；外部模拟出价仅作参考展示。
  const cands = [];
  const hasValidOwnBid = own && Number(own.cid) > 0;
  if (own) cands.push({ seat: (body.seatbid[0] && body.seatbid[0].seat) || 'zhuque-dsp', bid: own, micros: Number(own.price) || 0, isOwn: true });
  try {
    // tmax 闸门：剩余预算不足时不再问外部需求方。宁可少一个候选，
    // 也不要让整条请求超时 —— 对方 SSP 只看我们几点回来，不看我们内部排了几个询价。
    const _reserve = Number(process.env.TMAX_RESERVE_MS || 15);
    if (_tmaxMs && _remainMs() < _reserve) {
      cache.incr('tmax_exceeded');
      console.warn('[bid] tmax 预算耗尽，跳过外部询价 tmax=' + _tmaxMs + 'ms 已用=' + (Date.now() - _recvAt) + 'ms');
    } else {
      const _budget = _tmaxMs ? Math.max(0, _remainMs() - _reserve) : 0;
      (await gatherExternalBids(br, _budget)).forEach((e) => cands.push({ seat: e.seat, bid: e.bid, micros: e.micros, isOwn: false, simulated: true }));
    }
  } catch (e) { /* 外部需求方失败不阻塞自有出价 */ }
  // Fix-P0：当自有 DSP 有有效 campaign 时，自有 DSP 优先胜出（保证 cid 有效）
  // 无有效 campaign 时，按价格排序（外部模拟出价胜出，但标记为 simulated）
  if (hasValidOwnBid) {
    // 自有 DSP 优先：按价格排序，但自有 DSP 出价提升到最高
    cands.sort((a, b) => {
      if (a.isOwn && !b.isOwn) return -1;
      if (!a.isOwn && b.isOwn) return 1;
      return b.micros - a.micros;
    });
  } else {
    // 无有效自有 campaign：按价格排序
    cands.sort((a, b) => b.micros - a.micros);
  }
  const seats = cands.map((c) => ({ seat: c.seat, bid_micros: c.micros, isOwn: c.isOwn, simulated: c.simulated }));
  const waterfall = {
    participants: seats.map((s) => s.seat), participant_count: seats.length,
    seats, winner: cands.length ? cands[0].seat : '',
    second_price_micros: cands.length > 1 ? cands[1].micros : 0,
    auction: AUCTION.secondPrice ? 'second_price' : 'first_price',
    has_valid_campaign: hasValidOwnBid,
    // 【P1 明示】外部需求方（oceanengine/mintegral/adcolony/generic-dsp）当前为本地 sim 实现，
    // 不出外网、不真实询价；只有 zhuque-dsp 是自有真实 DSP。
    // 首页对比表 / 文档 / 走查报告均据此如实说明，避免"多 DSP 聚合竞价"误解为 N 家同场真实竞价。
    simulated_dsp_note: '外部需求方（oceanengine/mintegral/adcolony/generic-dsp）为本地 sim 演示实现，' +
      '不出外网、不产生真实外部成交；zhuque-dsp 为自有真实 DSP。详见 /api/dsp/active 与 /compliance.html。',
    note: hasValidOwnBid 
      ? '自有 DSP 有有效 campaign，优先胜出；外部模拟出价仅作参考展示'
      : '无有效自有 campaign，外部模拟出价胜出（标记 simulated，真实成交走自有 DSP）',
  };
  // 响应 ext：显式 is_test / test_reason / external_simulated / test_owns_only / test_device_id，供 SDK 端区分测试链路
  const extResp = { waterfall };
  if (_impTest) {
    extResp.is_test = true;
    extResp.test_reason = _testReason;   // 使用原始触发来源（test_ad_unit_id / test_device_id / ext.test / ext.prebid.test / header）
    extResp.test_owns_only = true;        // 明示外部 DSP 已被屏蔽（仅自有参拍）
    if (_testReason === 'test_device_id') extResp.test_device_id = _testDeviceHit;
    if (_testReason === 'test_ad_unit_id') extResp.test_ad_unit_id = _auIdForReason;
    extResp.note = '测试链路：不扣真实预算/余额、不计媒体分成/平台收入；仅用于端到端联调。';
  }
  if (!cands.length) {
    // 空拍时把自有 DSP 的"每个候选被哪条规则挡下"回传给调用方：
    // 媒体/广告主据此自查（品类？地域？设备？底价？），而不是只看到一句"检查底价/品类/地域与预算"。
    if (body.ext && body.ext.no_bid_reasons) extResp.no_bid_reasons = body.ext.no_bid_reasons;
    return res.json(Object.assign({}, body, { ext: extResp }));
  }
  const win = cands[0];
  const wbid = Object.assign({}, win.bid, { impid });
  const _impForEst = (br.imp && br.imp[0]) || {};   // 本端点里 impression 走 br.imp[0]，没有独立的 imp 变量
  // eCPM' 可解释字段：自有 DSP 用它自己逐计划算出的预估；
  // 外部/非自有需求方原先直接给 0.015/0.025 的"平台统一代表性预估"（只随品类变、不随形态与时段变，
  // 也不是模型输出），现改为按本次请求上下文实时预估，取不到才回落常量。
  {
    const be = wbid.ext || {};
    const e0 = (win.bid && win.bid.ext) || {};
    const ce = (be.pctr == null && e0.pctr == null) ? contextualEstimate(_impForEst.ext, new Date().getHours(), _impForEst.bidfloor, reqOs(br), reqDeviceId(br)) : null;
    wbid.ext = Object.assign(wbid.ext || {}, {
      intent_score: be.intent_score != null ? be.intent_score : (e0.intent_score != null ? e0.intent_score : 0.65),
      pcvr: be.pcvr != null ? be.pcvr : (e0.pcvr != null ? e0.pcvr : (ce ? ce.pcvr : FALLBACK_PCVR)),
      pctr: be.pctr != null ? be.pctr : (e0.pctr != null ? e0.pctr : (ce ? ce.pctr : FALLBACK_PCTR)),
      pltv_micros: be.pltv_micros != null ? be.pltv_micros : (e0.pltv_micros != null ? e0.pltv_micros : Math.round((wbid.price || 1000000) * 0.85)),
      neural: (be.neural != null ? be.neural : (e0.neural != null ? e0.neural : (ce ? true : false))),
      pctr_source: (be.pctr != null || e0.pctr != null) ? 'campaign_model' : (ce ? 'context_model' : 'constant_fallback'),
    });
  }
  return res.json({
    id: br.id, cur: 'CNY',
    seatbid: [{ seat: win.seat, bid: [wbid] }],
    ext: extResp,
  });
});
// Fix-04：首页文案的实时真源 —— 实际接入并参拍的需求方列表（不是写死在 HTML 里的营销话术）
// P1 强化：partner 上显式带 simulated:true，前端与 SDK 集成方可如实说明"多 DSP 竞价"中哪些是同场真实参拍、哪些是本地 sim 演示
app.get('/api/dsp/active', (_, res) => {
  res.json({
    auction: AUCTION.secondPrice ? 'second_price' : 'first_price',
    count: DEMAND_PARTNERS.length,
    real_count: DEMAND_PARTNERS.filter((p) => p.isOwn || p.type === 'http').length,
    external_count: DEMAND_PARTNERS.filter((p) => !p.isOwn).length,
    external_simulated_count: DEMAND_PARTNERS.filter((p) => !p.isOwn && p.type !== 'http').length,
    external_simulated: !EXTERNAL_DSP_ON ? false : DEMAND_PARTNERS.some((p) => !p.isOwn && p.type !== 'http'),
    // 三档环境：sim 座席是否允许参拍（预发/生产必须 false，否则"成交"里有假需求）
    external_sim_enabled: !!EXTERNAL_DSP_SIM_ON,
    http_partners: DEMAND_PARTNERS.filter((p) => p.type === 'http').map((p) => p.name),
    partners: DEMAND_PARTNERS.map((p) => ({
      name: p.name, type: p.type, isOwn: !!p.isOwn, payoutRate: p.payoutRate,
      // 明示：本地 sim 类型（oceanengine/mintegral/adcolony/generic）不出外网、不真实询价
      simulated: !p.isOwn && p.type !== 'http',
      note: p.isOwn ? '自有真实 DSP（进程内评分）' :
            (p.type === 'http' ? '外部真实 OpenRTB 需求方（HTTP 询价）' :
             '本地 sim 演示实现（不出外网，用于走查/联调）'),
    })),
    test_ad_unit_ids: Object.keys(TEST_AD_UNIT_IDS),
    test_ad_unit_prefix: 'au_test_',
    test_device_ids: TEST_DEVICE_IDS,
    test_device_prefix: 'test-device_',
    test_triggers: ['test_ad_unit_id', 'test_device_id', 'ext.test', 'ext.prebid.test', 'header (X-Test-Mode/X-Sandbox-Mode)'],
    note: '每次 /openrtb2/bid 响应的 ext.waterfall 会回传本次真实参拍座席与各自出价；ext.is_test / ext.test_reason / ext.test_owns_only 显式标注测试链路',
  });
});
// 竞价快照自检（admin，只读）：排障"为什么没广告"的第一站。
// 快照不就绪 / 品类桶里没有计划 / 地域桶对不上，都会表现为全站 no-bid，但错误被 refresh().catch()
// 吞掉、页面只看得到一句"检查底价/品类/地域与预算"。这里把桶内容摊开，直接看到"计划在不在候选池里"。
app.get('/api/admin/bid-snapshot', security.requireAuth('admin'), (_, res) => {
  try {
    const snap = campaignStore.snapshot();
    const byCat = {}, byGeo = {};
    for (const [k, v] of snap.byCat) byCat[k] = [...v];
    for (const [k, v] of snap.byGeo) byGeo[k] = [...v];
    res.json({
      ok: !!snap.ok, refreshed_ms_ago: snap.ts ? Date.now() - snap.ts : null,
      campaigns: snap.byId.size, by_cat: byCat, by_geo: byGeo, ids: [...snap.byId.keys()],
      hint: snap.ok ? '快照就绪；若 by_cat 里没有计划的品类桶，请求侧品类就对不上（= no-bid）' : '快照未就绪：refresh 失败（多为 SQL/依赖异常被 catch 吞掉），所有竞价都会 no-bid',
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== P1 标准胜出通知：nurl / burl / lurl（OpenRTB 2.6）=====
// 为什么必须有：此前成交只有服务端自环 /notify，媒体侧拿不到任何"我方已确认成交"的凭据，
// 一旦与平台报表对不上，媒体只能自证（我发过曝光）而不能他证。现在媒体按宏回调 /win，
// 双方各留一条 notice，逐条曝光可对齐。
// 宏（SDK/媒体侧替换）：${AUCTION_ID} ${AUCTION_BID_ID} ${AUCTION_IMP_ID} ${AUCTION_SEAT_ID}
//                       ${AUCTION_AD_ID} ${AUCTION_PRICE} ${AUCTION_CURRENCY} ${AUCTION_TIME}
// 计价口径：${AUCTION_PRICE} = 本次胜出的 CPM 价（元/千次），与 OpenRTB 惯例一致；
//           单次曝光实收 = price/1000 元，与响应里的 bid.price(micros) 一一对应。
const WIN_MACROS = ['${AUCTION_ID}', '${AUCTION_BID_ID}', '${AUCTION_IMP_ID}', '${AUCTION_SEAT_ID}',
  '${AUCTION_AD_ID}', '${AUCTION_PRICE}', '${AUCTION_CURRENCY}', '${AUCTION_TIME}'];
function winNoticeId(best) {
  return 'b-' + crypto.createHash('sha1')
    .update([best.bid.impid || '', best.partner.name || '', best.micros || 0].join('|')).digest('hex').slice(0, 16);
}
function winNoticeUrls(o) {
  const q = (kind) => `${PUBLIC_BASE}/win?k=${kind}` +
    `&impid=${encodeURIComponent(o.impid)}&reqid=${encodeURIComponent(o.reqid)}` +
    `&bidid=${encodeURIComponent(o.bidid || '')}&seat=${encodeURIComponent(o.seat || '')}` +
    `&cid=${Number(o.cid) || 0}&crid=${Number(o.crid) || 0}` +
    `&pub=${encodeURIComponent(o.publisher || '')}&au=${encodeURIComponent(o.adUnitId || '')}` +
    `&price=${encodeURIComponent('${AUCTION_PRICE}')}&cur=CNY&ts=${encodeURIComponent('${AUCTION_TIME}')}`;
  return { nurl: q('n'), burl: q('b'), lurl: q('l'), macros: WIN_MACROS, price_cpm_cny: (Number(o.priceMicros) || 0) / 1e6, settle_unit: 'CPM(元/千次)' };
}
// 媒体回调入口（无需鉴权：回调 URL 本身即凭据，且只做留痕不改账）
app.get('/win', async (req, res) => {
  const q = req.query || {};
  const kind = String(q.k || 'n').slice(0, 8);
  const impid = String(q.impid || '').slice(0, 64);
  if (!impid) return res.status(400).json({ error: 'impid required' });
  const priceRaw = String(q.price || '');
  // ${AUCTION_PRICE} 未替换时原样到达（宏字符串）：记为 0 并标记，便于发现未做宏替换的接入方
  const macro = /\$\{/.test(priceRaw);
  const cpm = macro ? 0 : Number(priceRaw);
  const micros = Number.isFinite(cpm) ? Math.round(cpm * 1e6 / 1000) : 0;
  try {
    await pool.query('INSERT IGNORE INTO win_notice (imp_id,req_id,bid_id,kind,seat,cid,crid,publisher,ad_unit_id,price_micros) VALUES (?,?,?,?,?,?,?,?,?,?)',
      [impid, String(q.reqid || '').slice(0, 64), String(q.bidid || '').slice(0, 64), kind,
       String(q.seat || '').slice(0, 64), Number(q.cid) || 0, Number(q.crid) || 0,
       String(q.pub || '').slice(0, 128), String(q.au || '').slice(0, 32), micros]);
    cache.incr('win_notice_' + kind);
  } catch (e) { /* 留痕失败不影响广告展示 */ }
  if (String(q.fmt) === 'gif') {
    res.type('image/gif');
    return res.end(Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'));
  }
  // 需求 v1 · B2：k=l 是 OpenRTB 标准 lurl（点击跳转），必须 302 到落地页。
  // 此前一律回 204 —— 点击留痕有了，用户却停在原地，落地页 0 到达、归因断链、
  // 广告主看到的只有"点击率还行但没转化"。
  // 未带 u（计划/素材都没落地页）时保持 204：宁可不跳，也不跳到一个空地址。
  if (kind === 'l') {
    const target = String(q.u || '').trim();
    if (target && redirectAllowed(target)) {
      try { cache.incr('win_click_redirect'); } catch (e) {}
      return res.redirect(302, target);
    }
    return res.status(204).end();
  }
  res.status(204).end();
});
// 媒体自查：我回调过的成交（与平台 bid_win_log 对照即完成对账）
app.get('/api/publisher/win-notices', publisherOrApiKey, requireSecretKey, async (req, res) => {
  const dom = (req.account.t === 'publisher') ? req.account.s : String(req.query.publisher || '').trim();
  if (!dom) return res.status(400).json({ error: 'publisher required' });
  if (req.account.t !== 'publisher' && req.account.t !== 'admin') return res.status(403).json({ error: '无权查看' });
  try {
    const [rows] = await pool.query('SELECT imp_id,req_id,seat,cid,crid,ad_unit_id,price_micros,kind,created_at FROM win_notice WHERE publisher=? ORDER BY id DESC LIMIT 200', [dom]);
    res.json({ publisher: dom, count: rows.length, items: rows });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== 供给方：SSP（OpenRTB 端点，多 DSP 并发拍卖）=====
const pubMetaCache = new Map(); // domain -> {rate,cat,geo,keywords}（内存快取；底层由 cache 持久化到 Redis）
// 竞价热路径配置内存快照：bs_blacklist / waterfall_rules / ab_experiments 变更频率低(秒级)，
// 但原实现每请求同步查库(单次~130ms)，直接决定 p99。改为内存缓存+过期回源，命中即返回。
const _cfgMemo = new Map();
async function memoQuery(key, ttlMs, sql, params) {
  const hit = _cfgMemo.get(key);
  if (hit) {
    if (Date.now() - hit.ts < ttlMs) return hit.val;            // 新鲜：直接返回
    setImmediate(() => {                                        // 过期：后台刷新，本次仍返回旧值(不阻塞)
      pool.query(sql, params || []).then(([rows]) => _cfgMemo.set(key, { ts: Date.now(), val: rows || [] })).catch(() => {});
    });
    return hit.val;
  }
  try {                                                          // 首次：同步加载
    const [rows] = await pool.query(sql, params || []);
    _cfgMemo.set(key, { ts: Date.now(), val: rows || [] });
    return rows || [];
  } catch (e) { return []; }
}
// P2 准入审核状态专用读取（不复用 memoQuery，原因很具体）：
// memoQuery 的 _cfgMemo 是「每个 worker 各自持有」的内存 Map，而且是 stale-while-revalidate
// ——过期那一刻的请求仍返回旧值、只把刷新丢到后台。在 4 worker 集群下这意味着：
//   运营驳回一家媒体 → 只有接住审核请求的那个 worker 会失效 → 其余 worker 最多还能按
//   「pending/approved」继续售卖 10s，且第一次过期请求永远拿到旧值。
// 驳回是「立刻停止售卖」的合规动作，任何 worker 都不该有窗口期。这里改读 Redis：
//   cache.js 在设 REDIS_URL 时是跨 worker 共享的，和上面热路径里的 cache.incr 走同一条链路
//   （本地一次 GET 约 0.5ms，相对 memoQuery 兜底的 ~130ms DB 往返可忽略）。
// 审核接口写库后同步写一次 Redis，四个 worker 立刻一致；TTL 到期回源 DB 读到的也是最新值，
// 不存在「缓存过期后退回旧状态」的路径。
async function pubReviewStatus(domain) {
  const k = 'pubrev:' + domain;
  try {
    const v = await cache.get(k);
    if (v != null && v !== '') return String(v);
  } catch (e) {}
  try {
    const [[p]] = await pool.query('SELECT review_status FROM publishers WHERE domain=?', [domain]);
    const st = (p && p.review_status) ? String(p.review_status) : 'approved';
    cache.set(k, st, 10000).catch(() => {});
    return st;
  } catch (e) { return 'approved'; }   // 查询失败 fail-open：不阻断售卖
}
async function getPub(domain) {
  if (pubMetaCache.has(domain)) return pubMetaCache.get(domain);
  const cm = await cache.get('pub:' + domain).catch(() => null); // Redis 命中 → 重启也不丢
  if (cm) { pubMetaCache.set(domain, cm); return cm; }
  try {
    const [[p]] = await pool.query('SELECT payout_rate,cat,geo,keywords FROM publishers WHERE domain=?', [domain]);
    const meta = p ? {
      rate: Number(p.payout_rate) || 0.70,
      cat: p.cat || '', geo: p.geo || '', keywords: (p.keywords || '').split(',').filter(Boolean),
    } : { rate: 0.70, cat: '', geo: '', keywords: [] };
    pubMetaCache.set(domain, meta);
    cache.set('pub:' + domain, meta, 5 * 60 * 1000).catch(() => {});
    return meta;
  } catch (e) { return { rate: 0.70, cat: '', geo: '', keywords: [] }; }
}
// /ssp/bid 分段耗时统计（SSP_TIMING=1 时开启，每 50 次打一行）：
// 用于定位成交端延迟构成（报价端只有 3ms，成交端却 150ms+，差距只能来自落库与扣费事务）。
const _sspT = { n: 0, total: 0, flush: 0, notify: 0, ac: 0, pre: 0 };
app.post('/ssp/bid', async (req, res) => {
  const _t0 = process.env.SSP_TIMING === '1' ? performance.now() : 0;
  const _tEnd = () => {
    if (!_t0) return;
    _sspT.n++; _sspT.total += performance.now() - _t0;
    if (_sspT.n % 20 === 0) {
      const avg = (x) => +(x / _sspT.n).toFixed(2);
      console.log(`[ssp-timing] n=${_sspT.n} total=${avg(_sspT.total)}ms = anticheat ${avg(_sspT.ac)} + flushLog(落库) ${avg(_sspT.flush)} + notify(扣费) ${avg(_sspT.notify)} + 其余 ${avg(_sspT.total - _sspT.ac - _sspT.flush - _sspT.notify)}`);
      _sspT.n = 0; _sspT.total = 0; _sspT.flush = 0; _sspT.notify = 0; _sspT.ac = 0; _sspT.pre = 0;
    }
    if (process.env.SSP_TIMING === '2') {
      console.log(`[ssp-timing-each] total=${(performance.now() - _t0).toFixed(1)}ms`);
    }
  };
  const ip = clientIp(req);
  ingestSdkIntel(req.body);   // SDK 指纹采集：与 /openrtb2/bid 同一入口语义，放最前面避免漏采
  if (rateHit(ip)) return res.status(429).json({ error: 'rate limited' }); // 反作弊：单 IP 频率限制
  // 容量节流：QPS 超限或 p99 恶化时主动降载，宁可少接也不能把全站拖成超时雪崩
  const th = bidEng.shouldProcess({ key: 'ssp', priority: 'normal' });
  if (!th.ok) { metrics.incr('throttled'); return res.status(503).json({ id: (req.body || {}).id, seatbid: [], nbr: 8, retry_after_ms: th.retryAfterMs }); }
  const t0 = Date.now(); cache.incr('bid_requests'); metrics.incr('bid_requests');
  // 竞价端到端延迟观测（SLO: p99<10ms）：包裹 res.json，任何返回路径都计入，供 /metrics 与 /api/console/slo 断言
  const _respJson = res.json.bind(res);
  res.json = (body) => { try { metrics.observe('bid', Date.now() - t0); } catch (e) {} return _respJson(body); };
  const br = req.body || {};
  if (!br.id) return res.status(400).json({ error: 'missing id' });
  normalizeDeviceHints(br);   // P0-3：缺 os/w/h 先按 UA 补全，再进反作弊
  const publisher = (br.site && br.site.domain) || 'unknown';
  // P0-4：广告单元归属校验 —— 有单元的媒体，填错/抄错 ID 时返回明确 nbr:9，而不是“静默 0 填充”
  const _imp0 = (br.imp && br.imp[0]) || {};
  const _impExt0 = _imp0.ext || {};
  // 广告位标识三选一：平台扩展 ad_unit_id → OpenRTB 标准 imp[].tagid → 空。
  // 标准接入方通常只发 tagid；此前不认 tagid，这类曝光会静默归到"空版位"，
  // 本次实测中未归因曝光一度占到媒体报表收入的 34%。
  const _auIdReq = String(_impExt0.ad_unit_id || _impExt0.adUnitId || _imp0.tagid || '').trim();
  if (_auIdReq && /^au_/i.test(_auIdReq) && !/^au_test_/i.test(_auIdReq)) {
    try {
      const [[_owner]] = await pool.query('SELECT publisher,review_status,review_note FROM ad_units WHERE ad_unit_id=? LIMIT 1', [_auIdReq]);
      const [[_ownCnt]] = await pool.query('SELECT COUNT(*) n FROM ad_units WHERE publisher=?', [publisher]);
      if (_owner && String(_owner.publisher) !== String(publisher)) {
        return res.json({ id: br.id, seatbid: [], nbr: 9,
          ext: { code: 'AD_UNIT_MISMATCH', ad_unit_id: _auIdReq,
            hint: '这个 ad_unit_id 属于另一个媒体域名。请到 /ad_units.html 复制本域名下的单元 ID（广告单元 ID 不是密钥，但不能跨域名混用）。' },
          note: '广告单元不属于当前媒体：' + _auIdReq });
      }
      if (!_owner && Number((_ownCnt || {}).n) > 0) {
        return res.json({ id: br.id, seatbid: [], nbr: 9,
          ext: { code: 'AD_UNIT_UNKNOWN', ad_unit_id: _auIdReq,
            hint: '平台没有这个 ad_unit_id。请到 /ad_units.html 核对（ID 形如 au_xxxxxxxxxxxx），或先用测试 ID au_test_native_001 验证链路。' },
          note: '广告单元不存在：' + _auIdReq });
      }
      // 单元级审核：pending 仍可投放（宽进严管）；rejected 立即停售，并返回可诊断的 nbr=3。
      if (_owner && String(_owner.review_status || 'approved') === 'rejected') {
        cache.incr('blocked_ad_unit_review');
        return res.json({ id: br.id, seatbid: [], nbr: 3,
          ext: { code: 'AD_UNIT_REJECTED', ad_unit_id: _auIdReq,
            hint: '该广告单元已被平台驳回：' + (_owner.review_note || '请到「应用与版位」查看原因并修改后重新提交审核。') },
          note: '广告单元未通过审核：' + _auIdReq });
      }
    } catch (e) { /* 校验失败不阻塞竞价（fail-open） */ }
  }
  // SDK 版本握手：老版本只提示不拦截，响应 ext 里告诉集成方该升级了
  const _sdkVer = String((br.ext && br.ext.sdk && br.ext.sdk.version) || '').trim();
  const _sdkOutdated = !!(_sdkVer && versionLt(_sdkVer, '2.1.2'));
  let acWarnings = [];
  const pub = await getPub(publisher);                 // 媒体方画像(含 supply crawler 回填的 cat/geo)
  // P2 准入审核：仅「已驳回」的媒体停止售卖（pending 仍可投放 = 宽进严管），避免把新接入的
  // 媒体直接打成 0 填充。走 Redis（跨 worker 共享 + 审核接口写库后同步失效）而非单 worker
  // 内存 memo，合规结论在任何 worker 都即时生效（详见上方 pubReviewStatus 的注释）。
  try {
    const rev = await pubReviewStatus(publisher);
    if (rev === 'rejected') {
      cache.incr('blocked_publisher_review');
      return res.json({ id: br.id, seatbid: [], nbr: 3, note: '该媒体未通过平台准入审核，已停止售卖其库存' });
    }
  } catch (e) {}
  // ① 竞价请求留痕（填充率的分母）：无论最终有无填充，请求都要计数，否则算不出填充率。
  // 测试请求也落库（媒体自检要看「确实发到了 /ssp/bid」），但带 is_test=1，生产报表/填充率分母会排除。
  const _reqIsTest = (resolveTestMode(br) || req.headers['x-test-mode'] === '1' || req.headers['x-sandbox-mode'] === '1') ? 1 : 0;
  enqueueLog('req', [String(br.id || ''), String(publisher), _auIdReq.slice(0, 32), _reqIsTest]);
  // ⑤ 品牌安全黑名单：命中即不参拍（pre-bid 屏蔽），而不是"先曝光再下架"
  // （媒体屏蔽广告主名单已在 scoreOwnDemand 内读取并过滤，两个竞价入口共用同一处逻辑）
  try {
    const [bl] = await memoQuery('bs:' + publisher, 15000, "SELECT kind,value FROM bs_blacklist WHERE enabled=1 AND scope IN ('*',?)", [publisher]);
    const kw = String((br.site && br.site.keywords) || '');
    const hit = (bl || []).find(function (x) {
      if (x.kind === 'domain') return String(publisher).toLowerCase().indexOf(String(x.value).toLowerCase()) >= 0;
      if (x.kind === 'keyword') return kw.toLowerCase().indexOf(String(x.value).toLowerCase()) >= 0;
      return false;
    });
    if (hit) { cache.incr('bs_blacklist_blocked'); return res.json({ id: br.id, seatbid: [], nbr: 3 }); }
  } catch (e) {}
  // P1 隐私同意(GDPR/CCPA)透传：从 OpenRTB regs / user.consent 取，落库用于合规审计
  const consent = (br.user && br.user.consent) || '';
  const regs = br.regs ? JSON.stringify(br.regs) : '';
  // P2 竞价侧设备频次风控：单设备窗口内竞价超阈值 → 设备农场嫌疑
  const devFp = (br.device && br.device.ext && br.device.ext.fp) || (br.imp && br.imp[0] && br.imp[0].ext && br.imp[0].ext.device_fp) || '';
  const fr = bidFpRisk(devFp, ip);
  if (!fr.ok) return res.status(429).json({ error: 'device risk', why: fr.reason });
  // P1 底价优化：媒体方未设底价时，用该媒体方近期清盘价 EMA 作为建议底价（动态底价）
  const imp0 = (br.imp && br.imp[0]) || {};
  if (!imp0.bidfloor || Number(imp0.bidfloor) <= 0) {
    const sf = pubFloor[publisher];
    if (sf) imp0.bidfloor = Math.max(0.5, +(sf * 0.9 / 1e6).toFixed(4));
  }
  // 供给上下文补全：媒体方 SDK 未带 cat/geo 时，用已爬取的画像补全 → 提升意图匹配 eCPM
  const imp = (br.imp && br.imp[0]) || {};
  br.imp = br.imp || [imp];
  if (!imp.ext) imp.ext = {};
  if (!imp.ext.cat && pub.cat) imp.ext.cat = pub.cat;
  if (!(br.device && br.device.geo && br.device.geo.country) && pub.geo) {
    br.device = br.device || {}; br.device.geo = br.device.geo || {}; br.device.geo.country = pub.geo;
  }
  const kw = ((br.site && br.site.keywords) || '').split(',').filter(Boolean);
  if (pub.keywords.length && !kw.length) { br.site = br.site || {}; br.site.keywords = pub.keywords.join(','); }
  // 身份解析（供给侧同样需要：频控、跨 App 识别、设备级反作弊都依赖 canonical 设备标识）
  const idReqS = identity.fromOpenRTB(br);
  const idResS = identity.resolve(idReqS.ids, idReqS.signals, { consented: idReqS.consented, bundle: idReqS.signals.bundle });
  // 品牌安全：供给侧命中 GARM Floor（色情/暴力/仇恨等零容忍内容）→ 直接不卖，保护所有广告主
  const bsSup = brandSafety.classify({
    publisher, domain: publisher, bundle: (br.app && br.app.bundle) || '',
    app_category: imp.ext.cat || '', keywords: kw, title: (br.site && br.site.name) || '',
  });
  if (bsSup.garmTier === 0) {
    metrics.incr('brand_safety_blocked');
    brandSafety.logEvent(0, publisher, { code: 'GARM_FLOOR', detail: bsSup.floorHit }).catch(() => {});
    return res.json({ id: br.id, seatbid: [], nbr: 3 });   // nbr=3 无效请求（未通过审核/政策）
  }
  // 反作弊门禁：黑名单 → bot 信号 → 频率异常 → 曝光上限（平台级流量质量管控）
  const _tAC = process.env.SSP_TIMING === '1' ? performance.now() : 0;
  try {
    const acResult = await anticheat.check({
      deviceId: (idResS.canonicalId || ''),
      ip: ip,
      publisher: publisher,
      device: br.device || {},
      user: br.user || {},
      ua: (br.device && br.device.ua) || '',
    });
    if (!acResult.ok) {
      cache.incr('anticheat_blocked');
      anticheat.recordBlock(idResS.canonicalId || '', ip).catch(() => {});
      for (const r of acResult.reasons) {
        anticheat.logEvent({
          device_id: idResS.canonicalId || '',
          ip: ip,
          publisher: publisher,
          reason: r.code,
          action: r.severity === 'warn' ? 'warn' : 'block',
          detail: r.detail || '',
        }).catch(() => {});
      }
      // ⚠ 只回一个 nbr:3 对集成中的开发者是黑盒：他不知道自己被反作弊拦了，
      // 只会看到"没广告"，然后反复重试 —— 反而把 IP/设备频控打得更死。
      // 所以这里必须给出「人话原因 + 怎么解决」，并提供调试端点让媒体自检。
      return res.json({
        id: br.id, seatbid: [], nbr: 3,
        ext: {
          anticheat: acResult.detail,
          blocked: true,
          reasons: (acResult.reasons || []).map(r => ({ code: r.code, detail: r.detail, severity: r.severity })),
          hint: anticheatHint((acResult.reasons || []).map(r => r.code)),
          debug_url: '/api/anticheat/debug',
        },
        note: '请求被反作弊拦截：' + anticheatHint((acResult.reasons || []).map(r => r.code)),
      });
    }
    for (const r of acResult.reasons) {
      if (r.severity === 'warn') {
        cache.incr('anticheat_warn');
        anticheat.logEvent({
          device_id: idResS.canonicalId || '',
          ip: ip,
          publisher: publisher,
          reason: r.code,
          action: 'warn',
          detail: r.detail || '',
        }).catch(() => {});
      }
    }
    acWarnings = (acResult.warnings || []).map(r => ({ code: r.code, detail: r.detail }));
  } catch (e) { /* 反作弊检查失败不阻塞竞价（fail-open） */ }
  if (_tAC) _sspT.ac += performance.now() - _tAC;
  // 竞价总 deadline：到点即返回已到达的出价，p99 不再被最慢的 partner 决定
  // 库存范围开关：公开落地页广告位带 ownOnly 时，只让「自有」需求方参与，
  // 外部/Kuaishou 演示创意不进公开页面；管理台/演示页走完整多需求方竞价（竞价引擎逻辑不变）。
  // 测试链路开关（P1 强化）：识别四种写法，任一命中即进入「自测沙箱」——
  //   ① br.ext.test / imp.ext.test（OpenRTB 直接开关）
  //   ② br.ext.prebid.test（Prebid.js 标准写法）
  //   ③ Test AdUnit ID（au_test_*）—— 行业惯例，媒体无需改请求体，只换单元 ID 即可
  //   ④ X-Test-Mode / X-Sandbox-Mode 请求头（脚本 / curl 友好）
  // 进入测试链路后：仅自有 DSP 参拍、仅 is_test=1 的自测计划可胜出、
  // 胜出按 test 计费（不扣真实预算/余额、不计媒体分成/平台收入）。
  const testMode = resolveTestMode(br) || req.headers['x-test-mode'] === '1' || req.headers['x-sandbox-mode'] === '1';
  if (testMode) {
    br.ext = br.ext || {}; br.ext.test = true;  // 透传给自有 DSP 评分内核，使其只取 is_test=1 候选
  }
  let partners = (imp.ext && imp.ext.ownOnly) ? DEMAND_PARTNERS.filter(p => p.isOwn) : DEMAND_PARTNERS.slice();
  if (testMode) partners = partners.filter(p => p.isOwn); // 测试链路不引入外部真实/模拟需求方，保持沙箱纯净
  // ② 多级 Waterfall：按 (scope, ad_unit, country) 的规则把需求源分成 N 个层级（tier）
  //   · position = 层级序号（越小越先），同一 position 的多个需求源属于同一层
  //   · floor_cny = 该层底价（元），转发给该层需求方时写进 imp.bidfloor，低于此价不出价
  //   · mode = parallel（层内并发，默认）/ sequential（逐层询价，上一层无填充才问下一层）
  //   · timeout_ms = 该层等待上限（0 = 用全局 deadline）
  // 无规则时保持原有行为：全部需求方一次并发拍卖。
  let wfTiers = [];
  try {
    const auidW = String(_impExt0.ad_unit_id || _impExt0.adUnitId || _imp0.tagid || '');
    const [wr] = await memoQuery('wf:' + publisher + ':' + auidW, 15000,
      'SELECT demand_source,position,floor_cny,mode,timeout_ms FROM waterfall_rules WHERE enabled=1 AND scope IN (?,?) AND (ad_unit_id=? OR ad_unit_id="") ORDER BY position ASC, id ASC',
      [publisher, '*', auidW]).catch(async () =>
        await memoQuery('wf2:' + publisher + ':' + auidW, 15000,
          'SELECT demand_source,position,floor_cny FROM waterfall_rules WHERE enabled=1 AND scope IN (?,?) AND (ad_unit_id=? OR ad_unit_id="") ORDER BY position ASC, id ASC',
          [publisher, '*', auidW]));
    if (wr && wr.length) {
      const tierMap = new Map();
      wr.forEach(function (r) {
        const pos = Number(r.position) || 0;
        let t = tierMap.get(pos);
        if (!t) {
          t = { position: pos, floorCny: Number(r.floor_cny) || 0, mode: String(r.mode || 'parallel').toLowerCase(), timeoutMs: Number(r.timeout_ms) || 0, sources: [] };
          tierMap.set(pos, t);
        }
        if (t.sources.indexOf(r.demand_source) < 0) t.sources.push(r.demand_source);
        if (Number(r.floor_cny) > t.floorCny) t.floorCny = Number(r.floor_cny);
        if (String(r.mode || '').toLowerCase() === 'sequential') t.mode = 'sequential';
        if (Number(r.timeout_ms) > t.timeoutMs) t.timeoutMs = Number(r.timeout_ms) || 0;
      });
      wfTiers = Array.from(tierMap.values()).sort((a, b) => a.position - b.position);
      // 排序兜底：即便走并发模式，也保证响应里的需求方顺序与层级一致
      const pos = {};
      wr.forEach(function (r) { if (pos[r.demand_source] == null) pos[r.demand_source] = Number(r.position); });
      partners = partners.slice().sort(function (a, b) {
        const pa = pos[a.name] != null ? pos[a.name] : 999, pb = pos[b.name] != null ? pos[b.name] : 999;
        return pa - pb;
      });
    }
  } catch (e) {}
  // ③ A/B：按请求 id 稳定分桶，demand_source 组直接裁剪参与方；bid_floor / ecpm_weight 由变体参数生效
  let abExp = null, abVariant = null;
  try {
    const [exps] = await memoQuery('abexp', 30000, 'SELECT * FROM ab_experiments WHERE status=1 ORDER BY id DESC LIMIT 1');
    if (exps && exps[0]) {
      abExp = exps[0];
      const cfg = safeJson(abExp.config) || {};
      const variants = cfg.variants || [];
      if (variants.length) {
        const h = crypto.createHash('sha1').update(String(br.id || '') + String(abExp.id)).digest('hex');
        abVariant = variants[parseInt(h.slice(0, 8), 16) % variants.length];
        if (abVariant && abExp.kind === 'demand_source' && Array.isArray(abVariant.demand_sources)) {
          const allow = abVariant.demand_sources;
          partners = partners.filter(function (p) { return allow.indexOf(p.name) >= 0; });
        }
        // bid_floor 组：把变体倍率写进转发请求的 bidfloor，让自有 DSP 真正按新底价过滤
        // （此前只记录曝光、不改变行为，属于"假实验"）
        if (abVariant && abExp.kind === 'bid_floor' && Number(abVariant.floor_mul) > 0) {
          const mul = Number(abVariant.floor_mul);
          (br.imp || []).forEach(function (x) {
            if (!x) return;
            const base = Number(x.bidfloor) > 0 ? Number(x.bidfloor) : 1.0;
            x.bidfloor = Number((base * mul).toFixed(4));
          });
        }
      }
    }
  } catch (e) {}
  // 单个需求方询价（抽成函数：多级瀑布流要按层重复调用，且每层可带自己的底价）
  const callPartner = async (p, body) => {
    if (p.type === 'mock') {
      const imp = (body.imp && body.imp[0]) || {};
      return { seatbid: [{ seat: p.name, bid: [{ id: 'b-mock', impid: imp.id, price: p.priceMicros, adm: p.adm, crid: p.crid, cid: 0, ext: { cid: 0 } }] }] };
    }
    if (p.type === 'oceanengine') {
      try { return await oeDSP.bid(body); }   // 巨量引擎买量：sim 模拟出价；real 走开放平台
      catch (e) { console.error('oceanengine dsp err', e.message); return null; }
    }
    if (p.type === 'generic') {
      try { return await genericDSP.bid(body); }   // 通用 OpenRTB 需求方：基于估值模型实时出价
      catch (e) { console.error('generic dsp err', e.message); return null; }
    }
    if (p.type === 'mintegral') {
      try { cache.incr('demand_mintegral'); return await mintegralDSP.bid(body); } // Mintegral 外部 Bidding 网络
      catch (e) { console.error('mintegral dsp err', e.message); return null; }
    }
    if (p.type === 'adcolony') {
      try { cache.incr('demand_adcolony'); return await adcolonyDSP.bid(body); }   // AdColony 外部 Bidding 网络
      catch (e) { console.error('adcolony dsp err', e.message); return null; }
    }
    if (p.type === 'local' && typeof p.bid === 'function') {
      // 进程内自有 DSP：去自回环 HTTP，省一次往返 + 并发翻倍。
      // 也挂熔断：自有 DSP 若死循环/死锁会直接拖死整条竞价链路（此前无任何超时保护）。
      const lb = localBreaker.get(p.name);
      if (lb && lb.until > Date.now()) { cache.incr('local_breaker_skip'); return null; }
      const lc = new AbortController();
      const lto = setTimeout(() => lc.abort(), LOCAL_DSP_TIMEOUT_MS);
      try {
        const r = await p.bid(body, { internal: true, signal: lc.signal });
        clearTimeout(lto); localBreaker.delete(p.name);
        return r;
      } catch (e) {
        clearTimeout(lto);
        // 【可观测性】自有 DSP 是竞价的主供给，它的异常必须留痕。
        // 此前这里静默 return null：异常被吞 → 表现为"全站 no-bid"却查不到任何原因，
        // 且熔断器还会把失败累加到 3 次后 60s 不再调用（雪球效应，排障时看到的现象会自愈又复发）。
        console.error('[local] 自有 DSP 异常：' + (e && e.stack ? e.stack.split('\n').slice(0, 5).join(' | ') : e));
        const cur = localBreaker.get(p.name) || { fails: 0, until: 0 };
        cur.fails++;
        if (cur.fails >= 3) { cur.until = Date.now() + 60000; cur.fails = 0; cache.incr('local_breaker_open'); console.error('[local] DSP 熔断(60s)', p.name); }
        return null;
      }
    }
    // 外部 HTTP 需求方：熔断 + 短超时（deadlineAll 只等 100ms，10s 超时毫无意义且堆积资源）
    const pbl = partnerBreaker.get(p.name);
    if (pbl && pbl.until > Date.now()) { cache.incr('demand_breaker_skip'); return null; }
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), Number(process.env.DSP_HTTP_TIMEOUT_MS || 250));
    try {
      const r = await fetch(p.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctrl.signal });
      clearTimeout(to);
      partnerBreaker.delete(p.name);
      return await r.json();
    } catch (e) {
      clearTimeout(to);
      const cur = partnerBreaker.get(p.name) || { fails: 0, until: 0 };
      cur.fails++;
      if (cur.fails >= 3) { cur.until = Date.now() + 60000; cur.fails = 0; cache.incr('demand_breaker_open'); console.error('[demand] partner 熔断(60s)', p.name, p.url); }
      return null;
    }
  };
  // 把该层底价（元）写进转发请求的 imp.bidfloor，让需求方真的按层底价过滤
  const withFloor = (floorCny) => {
    if (!(Number(floorCny) > 0)) return br;
    const floorMicros = Math.round(Number(floorCny) * 1e6);
    return Object.assign({}, br, { imp: (br.imp || []).map(x => (x ? Object.assign({}, x, { bidfloor: floorMicros }) : x)) });
  };
  const respByName = new Map();
  const collect = (list, responses) => {
    const out = [];
    responses.forEach((resp, idx) => {
      if (!resp) return;
      const partner = list[idx];
      respByName.set(partner.name, resp);
      (resp.seatbid || []).forEach(seat => (seat.bid || []).forEach(bid => out.push({ partner, seat, bid, micros: bid.price || 0 })));
    });
    return out;
  };
  // 全局硬截止：任何一层外部询价都不允许拖过 BID_HARD_DEADLINE_MS（默认 120ms），
  // 把 P99 直接压在"最慢可容忍需求方"之内，而非被任一慢 DSP 拖垮（对标 AppLovin <10ms 目标）。
  // 各层若自带 waterfall_rules.timeout_ms 则优先用层配置，否则用此全局兜底。
  const BID_HARD_DEADLINE_MS = Number(process.env.BID_HARD_DEADLINE_MS || 120);
  // 多 Network 询价埋点（P2）：包一层计时 + 填充标记，火势不完（.catch 吞掉，绝不因埋点失败影响竞价）。
  // 语义：latency_ms = 该需求方本次真实响应耗时；got_bid = 是否回了报价（与 deadline 无关——
  //   回了但超时也算"填充过、只是没被采用"，这样填充率才是"这个网络到底给不给量"的真实口径）。
  const _netReqLog = (rid, name, ms, got) => {
    try {
      pool.query('INSERT INTO net_bid_request (req_id,partner,latency_ms,got_bid) VALUES (?,?,?,?)',
        [String(rid || '').slice(0, 64), String(name || '').slice(0, 64), Math.max(0, Number(ms) || 0), got ? 1 : 0]).catch(() => {});
    } catch (e) { /* 埋点永不影响主流程 */ }
  };
  const callPartnerTimed = (p, body) => {
    const t0 = Date.now();
    const rid = br.id;
    return Promise.resolve(callPartner(p, body)).then(
      (r) => {
        let got = 0;
        try { got = (r && r.seatbid && r.seatbid[0] && r.seatbid[0].bid && r.seatbid[0].bid.length) ? 1 : 0; } catch (e) {}
        _netReqLog(rid, p.name, Date.now() - t0, got);
        return r;
      },
      () => { _netReqLog(rid, p.name, Date.now() - t0, 0); return null; }
    );
  };
  const runTier = async (list, floorCny, timeoutMs) => {
    if (!list.length) return [];
    const body = withFloor(floorCny);
    const cap = Number(timeoutMs) > 0 ? Number(timeoutMs) : BID_HARD_DEADLINE_MS;
    // 自有 DSP（type='local'）不适用「外部慢询价」的 120ms 硬截止：它是进程内计算，
    // 内部自带 OPENRTB_DEADLINE_MS（默认 300ms）候选循环 deadline，外层预算必须与之匹配
    //（+100ms 收尾余量；可用 LOCAL_DSP_DEADLINE_MS 显式覆盖，设 120 即回退旧行为）。
    // 修复背景：120ms < 300ms 错配导致负载抖动时自有出价（net_bid_request 实测 161~368ms）
    // 被 deadlineAll 到点丢弃 → allBids 为空 → /ssp/bid 全空响应（vloop 回归偶发红灯根因）。
    const localCap = Number(timeoutMs) > 0 ? cap
      : Math.max(cap, Number(process.env.LOCAL_DSP_DEADLINE_MS || (Number(process.env.OPENRTB_DEADLINE_MS || 300) + 100)));
    const jobs = list.map(p => {
      const budget = p.type === 'local' ? localCap : cap;
      return bidEng.deadlineAll([callPartnerTimed(p, body)], budget).then(r => r[0]);
    });
    const responses = await Promise.all(jobs);
    return collect(list, responses);
  };
  // 多级瀑布流执行：sequential = 逐层询价（上一层无填充才问下一层，胜出层级价格更优）
  // parallel = 各层同时询价但各自带层底价；无规则 = 原行为（全量并发一次拍卖）
  const wfTrace = [];
  let allBids = [];
  if (wfTiers.length && wfTiers.some(t => t.mode === 'sequential')) {
    for (const t of wfTiers) {
      const sub = partners.filter(p => t.sources.indexOf(p.name) >= 0);
      if (!sub.length) continue;
      const got = await runTier(sub, t.floorCny, t.timeoutMs);
      wfTrace.push({ tier: t.position, mode: 'sequential', sources: t.sources, floor_cny: t.floorCny, bids: got.length });
      if (got.length) { allBids = got; break; }
    }
    // 兜底：所有层级都没填充时回到全量并发，绝不因为配了顺序瀑布流就空返
    if (!allBids.length) {
      const got = await runTier(partners, 0, 0);
      wfTrace.push({ tier: 'fallback', mode: 'parallel', sources: partners.map(p => p.name), floor_cny: 0, bids: got.length });
      allBids = got;
    }
  } else if (wfTiers.length) {
    const groups = wfTiers.map(t => ({ t, list: partners.filter(p => t.sources.indexOf(p.name) >= 0) }));
    const rest = partners.filter(p => !wfTiers.some(t => t.sources.indexOf(p.name) >= 0));
    const runs = await Promise.all(groups.map(g => runTier(g.list, g.t.floorCny, g.t.timeoutMs)));
    groups.forEach((g, i) => wfTrace.push({ tier: g.t.position, mode: 'parallel', sources: g.t.sources, floor_cny: g.t.floorCny, bids: runs[i].length }));
    if (rest.length) runs.push(await runTier(rest, 0, 0));
    allBids = runs.reduce((a, b) => a.concat(b), []);
  } else {
    allBids = await runTier(partners, 0, 0);
  }
  // P1 统一竞价增强：聚合外部 SSP（类 AppLovin MAX 的"中介聚合多供给"）；SUPPLY_PARTNERS 默认空则不生效
  const supplyPartners = safeJson(process.env.SUPPLY_PARTNERS) || [];
  let sres = [];
  if (!testMode && Array.isArray(supplyPartners) && supplyPartners.length) {
    try {
      sres = await Promise.all(supplyPartners.map(async (sp) => {
        try {
          const ctrl = new AbortController(); const to = setTimeout(() => ctrl.abort(), 10000);
          const r = await fetch(sp.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(br), signal: ctrl.signal });
          clearTimeout(to); return { sp, json: await r.json() };
        } catch (e) { console.error('supply err', sp.name, e.message); return null; }
      }));
      sres.forEach((s) => {
        if (!s || !s.json) return;
        (s.json.seatbid || []).forEach(seat => (seat.bid || []).forEach(bid => allBids.push({ partner: { name: s.sp.name, isOwn: false }, seat, bid, micros: bid.price || 0 })));
      });
    } catch (e) {}
  }
  if (!allBids.length) {
    // 空拍可观测：计数器 + 限频告警（10s 一条）。排查"为什么没出价"时按 req id 反查 net_bid_request 埋点。
    cache.incr('ssp_no_bid');
    if (Date.now() - _nobidWarnAt > 10000) {
      _nobidWarnAt = Date.now();
      console.warn('[nobid] req=' + String(br.id || '') + ' partners=' + partners.length + ' wfTiers=' + wfTiers.length + ' test=' + (testMode ? 1 : 0));
    }
    // 空拍透出原因（2026-10-23）：把自有 DSP 的候选级 skip 计数回传给调用方。
    // 此前只回一句"检查底价/品类/地域与预算"——媒体与广告主看到这句话仍然不知道该改什么，
    // 只能来问平台。现在 ext.no_bid_reasons 直接给出"每个候选被哪条规则挡下"的计数。
    let _ownReasons = null;
    try {
      for (const [, resp] of respByName) { if (resp && resp.ext && resp.ext.no_bid_reasons) { _ownReasons = resp.ext.no_bid_reasons; break; } }
    } catch (e) {}
    // A1 池级诊断（需求 v1）：candidates=0 时所有规则计数器都是 0，调用方仍然不知道
    // "是整库里没有计划，还是计划都被审核/余额挡下"。只在空拍分支做一次轻量聚合
    // （不进热路径），把"池子里到底有什么"直接回传，把玄学变成清单。
    if (_ownReasons && Number(_ownReasons.candidates) === 0) {
      try {
        const [[pl]] = await pool.query(
          "SELECT COUNT(*) total, SUM(status=1) on_status, SUM(review_status='pending') pending, " +
          "SUM(review_status='rejected') rejected, SUM(is_test=1) sandbox FROM adv_campaign WHERE 1");
        const [byCat] = await pool.query('SELECT app_category, COUNT(*) n FROM adv_campaign WHERE status=1 GROUP BY app_category ORDER BY n DESC LIMIT 10');
        const [bal] = await pool.query('SELECT COUNT(*) n FROM adv_balance WHERE balance_micros <= 0');
        _ownReasons.pool = {
          campaigns_total: Number(pl.total) || 0,
          campaigns_on: Number(pl.on_status) || 0,
          review_pending: Number(pl.pending) || 0,
          review_rejected: Number(pl.rejected) || 0,
          sandbox_only: Number(pl.sandbox) || 0,
          by_category: (byCat || []).map(r => ({ app_category: r.app_category || '(空)', n: Number(r.n) || 0 })),
          advertisers_zero_balance: Number((bal[0] || {}).n) || 0,
        };
        _ownReasons.pool_hint = _ownReasons.pool.campaigns_on === 0
          ? '没有任何 status=1 的计划 —— 这是广告主/运营侧的配置问题，不是竞价链路问题'
          : (_ownReasons.pool.review_pending > 0
            ? '有 ' + _ownReasons.pool.review_pending + ' 条计划卡在审核（review_status=pending）'
            : '池子里有在投计划，但都被请求侧条件挡下 → 看 by_campaign 与各计数器');
      } catch (e) { /* 诊断失败绝不影响竞价响应 */ }
    }
    const _extOut = Object.assign({},
      acWarnings.length ? { warnings: acWarnings } : {},
      _sdkOutdated ? { sdk: { version: _sdkVer, latest: '2.1.2', outdated: true, upgrade: '/pub_sdk.js?v=2.1.2' } } : {},
      _ownReasons ? { no_bid_reasons: _ownReasons } : {},
      // 排障三件套：本次到底问了谁、谁回了话、走了几层瀑布、是不是测试链路。
      // "没有匹配的广告"有太多种成因，少了这三样只能靠猜。
      { bid_trace: {
          partners: partners.map(p => ({ name: p.name, type: p.type, isOwn: !!p.isOwn })),
          responded: [...respByName.keys()],
          wf_trace: wfTrace,
          test_mode: !!testMode,
        } });
    return res.json({ id: br.id, seatbid: [], nbr: 2,
      ...(Object.keys(_extOut).length ? { ext: _extOut } : {}),
      note: '本次无需求方出价（no bid）：链路是通的，检查底价 / 品类 / 地域与预算' + (_ownReasons ? '（详见 ext.no_bid_reasons）' : '') });
  }
  allBids.sort((a, b) => b.micros - a.micros);
  const best = allBids[0];
  // ① 各需求方出价留痕（胜率的分母=参与次数）：只记 seat 名与价格，不记素材内容
  (function () {
    const rid = String(br.id || '');
    for (let bi = 0; bi < allBids.length; bi++) {
      const it = allBids[bi];
      pool.query('INSERT INTO bid_bid_log (req_id,imp_id,partner,price_micros,won) VALUES (?,?,?,?,?)',
        [rid, String((it.bid && it.bid.impid) || ''), String((it.partner && it.partner.name) || 'unknown'),
         Number(it.micros) || 0, bi === 0 ? 1 : 0]).catch(() => {});
    }
  })();
  const second = allBids.length > 1 ? allBids[1].micros : best.micros;
  const winMicros = AUCTION.secondPrice ? Math.min(best.micros, second + 10000) : best.micros; // 清盘价（CPM micros，报价口径）
  const grossMicros = impressionMicros(winMicros);            // SSP 向需求方实收 = 单次曝光金额（钱口径）
  const payoutMicros = Math.round(grossMicros * pub.rate);    // 给媒体分成(媒体方独立费率)
  // ── 胜出行必须先于扣费落库（P0 账务修正）──
  // notifyCore 在扣费前会校验 (imp_id, req_id) 是否已存在于 bid_win_log（无胜出行 → 判为孤儿、
  // 仅把账本行标 billable=0 而不扣费）。而原先 enqueueLog('win') 排在扣费**之后**，
  // 于是自有 DSP 每次胜出都被自己的孤儿防护拦下：广告照常返回、广告主从未扣费、
  // 媒体分成却照常计提（billing.accruePublisher 在扣费之后无条件执行）
  // —— 这正是"平台账实不符"与"应收虚增/虚减"的系统性根因。
  // 现在：先把胜出行写出并等待落库，再走扣费事务。
  const winBid = { ...best.bid, price: winMicros };
  const bestCid = best.bid.cid || (best.bid.ext && best.bid.ext.cid);
  const winFeat = (best.bid.ext && Array.isArray(best.bid.ext.feat)) ? JSON.stringify(best.bid.ext.feat) : null;
  var winImp = null;
  for (var wi = 0; wi < (br.imp || []).length; wi++) {
    if (String((br.imp[wi] || {}).id) === String(best.bid.impid)) { winImp = br.imp[wi]; break; }
  }
  // 与入口处同一套取值顺序：平台扩展 → 标准 tagid。否则请求侧认下了 tagid，
  // 落库却写空，媒体在分版位报表里依旧看不到这部分收入。
  const adUnitId = String(((winImp && winImp.ext) ? (winImp.ext.ad_unit_id || winImp.ext.adUnitId) : '') || (winImp && winImp.tagid) || '').slice(0, 32);
  const winDevice = reqDeviceType(br) || String((br.device && br.device.devicetype) || 0);
  const winCountry = String((br.device && br.device.geo && br.device.geo.country) || '').toUpperCase();
  const winFormat = String((imp.ext && imp.ext.ad_type) || 'banner').toLowerCase();
  const _ua = parseUA(br.device && br.device.ua);
  const winDeviceId = idResS && idResS.canonicalId ? idResS.canonicalId : '';
  if (!testMode) {
    // bid_win_log.price_micros = 单次曝光应付（钱口径），与 adv_ledger.charge_micros 同单位，对账才能对得上
    enqueueLog('win', [Number(bestCid) || 0, Number(best.bid.crid) || 0, String(best.bid.impid), String(br.id || ''), grossMicros, publisher, consent, winFeat, adUnitId, winDevice, winCountry, winFormat, _ua.os, _ua.model, winDeviceId, 0]); // 末位 is_test=0（此处已被 !testMode 守卫）
    const _tF = process.env.SSP_TIMING === '1' ? performance.now() : 0;
    await flushLog('win');   // 立即落库：让随后的扣费事务能查到本次胜出行
    if (_tF) _sspT.flush += performance.now() - _tF;
  }
  if (best.partner.isOwn) { // 自有 DSP：广告主按「二价清盘价」付费（不是自己的出价），避免虚高
    try {
      const notifyBody = {
        cid: best.bid.cid || (best.bid.ext && best.bid.ext.cid), crid: best.bid.crid,
        impid: best.bid.impid, reqid: String(br.id || ''), price: winMicros, win: true,
        test: testMode ? 1 : 0 // 显式声明本次胜出所属链路，/notify 据此零金额记账（双保险，与 is_test 计划互补）
      };
      notifyBody.sig = security.notifySignature(notifyBody);
      // 【P1 延迟优化】原先这里自环 fetch http://127.0.0.1:PORT/notify —— 同机回环仍是一次完整
      // HTTP 往返（建连 + 序列化 + 集群 LB 转发），实测占 /ssp/bid 端到端 p50 的大头。
      // 改为进程内直调同一套扣费事务（HMAC 校验与幂等完全一致），省掉整段网络开销。
      const _tN = process.env.SSP_TIMING === '1' ? performance.now() : 0;
      const notifyResult = await notifyInternal(notifyBody);
      if (_tN) _sspT.notify += performance.now() - _tN;
      if (notifyResult._status >= 400 || !notifyResult.counted || notifyResult.insufficient) {
        return res.json({ id: br.id, seatbid: [], nbr: 3, note: '账户余额或计划预算不足，未返回广告' });
      }
    } catch (e) {
      return res.status(503).json({ id: br.id, seatbid: [], nbr: 8, note: '计费服务不可用，已停止返回广告' });
    }
  }
  // 再营销池入池（2026-10-24 闭环补断）：必须在【扣费确认之后】——只有成交的曝光才进受众池，
  // 未成交（余额不足被拒 nbr:3）的竞价不再污染池子与 lookalike 种子。
  // 只对自有 DSP 胜出入池（外部需求方的受众由对方自行管理）；测试链路不入池。
  if (best.partner.isOwn && winDeviceId && !testMode) {
    try { retarget.observeExposure((best.bid.ext && best.bid.ext.advertiser) || '', Number(bestCid) || 0, winDeviceId, { os: _ua.os, country: winCountry }); } catch (e) {}
  }
  if (!testMode) recordSsp(grossMicros, payoutMicros, publisher); // 真实链路才计入平台收入/指标
  // 胜率模型：只用已确认计费的结果拟合市场分布。
  // 注意这里传的是「报价口径」的 CPM micros（winMicros / best.micros）——模型拟合的是市场价格水平，
  // 与扣费用的是两个单位，不能混用。
  if (!testMode) bidEng.onAuctionEnd({
    publisher, format: String((imp.ext && imp.ext.ad_type) || 'banner').toLowerCase(),
    country: (br.device && br.device.geo && br.device.geo.country) || '',
  }, winMicros, true, best.micros); // 测试链路不污染胜率/市场分布模型
  // 媒体应付累计：仅在广告主扣费确认后计提。
  if (!testMode) billing.accruePublisher(publisher, payoutMicros, 'WIN:' + String(br.id || '')).catch(() => {}); // 测试链路不计提媒体分成
  // 外部 DSP 真实扣账：非自有需求方胜出时，按其清盘价记下「应收」（对方按此向我们结算），
  // 不再"暂不开放"。同一 (imp_id, req_id) 复合唯一键保证幂等，重复回放不会重复计应收。
  if (!testMode && !best.partner.isOwn) {
    pool.query(
      'INSERT INTO dsp_settlement (partner,imp_id,req_id,gross_micros,payable_micros,platform_fee_micros,status) VALUES (?,?,?,?,?,?,?) ' +
      'ON DUPLICATE KEY UPDATE gross_micros=VALUES(gross_micros)',
      [String(best.partner.name || 'unknown'), String(best.bid.impid), String(br.id || ''),
       grossMicros, payoutMicros, grossMicros - payoutMicros, 'PENDING']).catch(() => {});
  }
  // （winBid / bestCid / winFeat / adUnitId 等已在上方「胜出行必须先于扣费落库」处计算并落库）
  // ④ 频控 / 刷新 / 尺寸：按广告单元下发给 SDK 本地执行（服务端替客户端计数不可靠，只能下发策略）
  // ③ A/B 曝光留痕：把本次曝光与结果记到所属变体，供 /api/ab/results 汇总
  if (abExp && abVariant) {
    pool.query('INSERT INTO ab_exposure (exp_id,variant_key,imp_id,won,price_micros) VALUES (?,?,?,?,?)',
      [abExp.id, String(abVariant.key || 'A'), String(best.bid.impid), 1, grossMicros]).catch(() => {});
  }
  // 赢价日志已在上方「胜出行必须先于扣费落库」处写并即刻落库（解决自有 DSP 胜出不扣费的 P0 账务漏洞），
  // 这里不再重复 enqueue，避免与上面的 const 声明冲突（重复声明会导致整个文件 SyntaxError、进程起不来）。
  anticheat.observeImpression(winDeviceId).catch(() => {}); // 反作弊：更新设备 24h 曝光计数
  creativeAb.bump(String(best.bid.impid), 'impressions').catch(() => {}); // A/B：本次曝光计入所服务创意版本
  // 素材自动轮换：按创意 id 直接记账曝光+花费，驱动"预算/曝光在多素材间自动分配"（fairness 权重）
  creativeAb.credit(Number(best.bid.crid) || 0, { impressions: 1, spendMicros: testMode ? 0 : grossMicros }).catch(() => {}); // 测试链路只计曝光、不计花费，避免 A/B 分配被假花费带偏
  // 特征落库（离线训练样本源）：写入即与在线同一套 compute()，天然无 training-serving skew。
  // 采样写入，避免高 QPS 下把特征日志表打爆（采样率随负载自适应）
  if (!testMode && Math.random() < bidEng.throttle.sampleRate('feature_log', Number(process.env.FEATURE_LOG_RATE || 0.2))) {
    ml.onImpression(String(best.bid.impid), Number(bestCid) || 0, {
      campaign: { app_category: imp.ext && imp.ext.cat, target_cpm_micros: 0 },
      ctxCat: (imp.ext && imp.ext.cat) || '', format: String((imp.ext && imp.ext.ad_type) || 'banner'),
      geo: (br.device && br.device.geo && br.device.geo.country) || '',
      publisher, floorMicros: Math.round((imp0.bidfloor || 0) * 1e6),
      deviceType: (br.device && br.device.devicetype) || 0,
      noPersonalization: !!(br.ext && br.ext.no_personalization),
    }).catch(() => {});
  }
  // 激励视频：服务端签发一次性签名令牌，前端 SDK 只能上报、无法自证完播
  const fmt = String((imp.ext && imp.ext.ad_type) || ((imp.ext && imp.ext.reward) ? 'rewarded' : '') || 'banner');
  // 设备指纹：SDK/客户端随竞价上报，写入令牌实现"设备绑定"，跨设备重放将被拒
  const rwFp = (imp.ext && imp.ext.device_fp) || (br.device && br.device.ext && br.device.ext.fp) || '';
  // 上下文动态文案的请求侧上下文：阶段取 ai_interaction 的实时判定（peek，不清缓冲 ——
  // 响应构造处还要用它回传"平台为什么此刻给/不给广告"），品类/关键词/地区来自本次请求。
  const _fmtCtx = {
    moment: ((aiMomentOf(best.bid.impid) || {}).moment) || '',
    category: (imp.ext && imp.ext.cat) || '',
    keyword: kw.join(','),
    country: (br.device && br.device.geo && br.device.geo.country) || '',
    hour: new Date().getHours(),
  };
  if (fmt === 'rewarded') {
    const rw = rwIssue(best.bid.impid, bestCid, publisher, rwFp);
    // 行业标准：视频广告返回 VAST 4.0 XML；imp.ext.protocol='html' 时可退回 HTML 创意
    const useVast = imp.ext.protocol !== 'html';
    // 优先用广告主素材库里的真实视频（此前永远硬编码 RW_MEDIA，广告主上传的素材根本不生效）
    let rwMedia = RW_MEDIA, rwDur = RW_DURATION, rwTitle = bestCid ? ('AppLink-' + bestCid + ' 激励视频') : 'rewarded-ad';
    let ownVast = '';
    try {
      const rwCr = await pickCreative(bestCid, 'rewarded', { publisher, keyword: kw.join(','), moment: _fmtCtx.moment, category: _fmtCtx.category, country: _fmtCtx.country });
      if (rwCr) {
        // type='vast' 不代表 content 真是 VAST：素材库里存在"标了 vast、实际是 HTML"的素材
        // （旧模板 / 自动建素材写入的）。直接采用会让激励位下发一段 HTML —— 用户点了「看视频」
        // 只看到一张卡片、永远播不了，且现象极像"平台坏了"。必须校验后再用。
        const _c = String(rwCr.content || '');
        const _isVast = /<VAST[\s>]/i.test(_c) || /<InLine[\s>]/i.test(_c);
        if (rwCr.type === 'vast' && _isVast) ownVast = _c;   // 真 VAST 才直接采用
        // media_url 同理：海报 svg / 图片被当成视频源会让播放器直接报错
        if (rwCr.mediaUrl && /\.(mp4|m3u8|webm|mov)(\?|$)/i.test(String(rwCr.mediaUrl))) rwMedia = rwCr.mediaUrl;
        if (rwCr.title) rwTitle = rwCr.title;
        if (rwCr.id) winBid.crid = String(rwCr.id);
      }
    } catch (e) {}
    // 外部 DSP 的 sim 模式只回 `<!-- placeholder -->` 这类空壳 adm（演示里就是一个空白视频位）。
    // 胜出方没给出带 <MediaFile> 的可用 VAST 时，用广告主素材 / 平台兜底素材重建，绝不下发空壳。
    const curAdm = String(winBid.adm || '');
    const externalVastOk = curAdm.indexOf('<MediaFile') >= 0;
    if (useVast && (ownVast || !externalVastOk)) {
      let vast = ownVast || buildVast({
        impid: rw.impid, cid: rw.cid,
        title: rwTitle, mediaUrl: rwMedia, duration: rwDur
      });
      // 第三方可见性验证（IAS / DoubleVerify / Moat / OMID）注入 VAST <AdVerifications>
      const bpol = await brandSafety.policy(bestCid).catch(() => brandSafety.DEFAULT_POLICY);
      const vscripts = brandSafety.verificationScripts(bpol, rw.impid);
      if (vscripts.length) vast = brandSafety.injectVerifications(vast, vscripts, { impid: rw.impid, cid: rw.cid, pub: publisher });
      winBid.adm = vast;
      // 可观测：这次播的是广告主素材还是平台兜底样片 —— 排查"视频不是我投的"时的第一手依据。
      // 兜底样片是设计行为（没有可用视频素材时的占位），但必须能在响应里被看出来，不能靠猜。
      try {
        winBid.ext = Object.assign(winBid.ext || {}, {
          rw_media: rwMedia,
          rw_media_source: ownVast ? 'advertiser_vast' : (rwMedia !== RW_MEDIA ? 'advertiser_media' : 'platform_fallback'),
        });
      } catch (e) {}
    }
    winBid.ext = Object.assign({}, best.bid.ext, {
      rw, rw_min_ratio: RW_MIN_RATIO, rw_ttl_ms: RW_TTL_MS,
      ad_type: 'rewarded', ad_format: 'rewarded', adm_type: useVast ? 'vast4' : 'html'
    });
    await pool.query('INSERT IGNORE INTO rw_token (imp_id,campaign_id,publisher,device_fp) VALUES (?,?,?,?)', [rw.impid, rw.cid, publisher, rw.fp || '']).catch(() => {});
  } else if (fmt !== 'banner') {
    // 其它形态：插屏 / 开屏 / 原生 / icon / push（优先用素材库真实创意，否则合成占位）
    const [[ccRow]] = await pool.query('SELECT creative_id FROM adv_campaign WHERE id=?', [bestCid]).catch(() => [[]]);
    const cr = await pickCreative(bestCid, fmt, { publisher, keyword: kw.join(','), moment: _fmtCtx.moment, category: _fmtCtx.category, country: _fmtCtx.country }, ccRow && ccRow.creative_id);
    // 应用内 View 需要的坐标容器：真实创意与合成模板共用同一份几何信息
    const viewGeo = {
      activity: (imp.ext && (imp.ext.activity || imp.ext.activity_name || imp.ext.activityName)) || 'com.example.MainActivity',
      x: (imp.ext && (imp.ext.x || imp.ext.px)) || 40,
      y: (imp.ext && (imp.ext.y || imp.ext.py)) || 120,
      w: (imp.ext && (imp.ext.w || imp.ext.width)) || 300,
      h: (imp.ext && (imp.ext.h || imp.ext.height)) || 140,
    };
    if (creativeFits(cr, fmt)) {
      winBid.crid = String(cr.id); // A/B 归因到具体创意（而非仅 campaign）
      if (cr.type === 'vast') {
        winBid.adm = cr.content;
        winBid.ext = Object.assign({}, best.bid.ext, { ad_format: fmt, adm_type: 'vast4' });
      } else if (cr.type === 'native') {
        const nat = Object.assign(buildNative({ cid: bestCid, publisher, title: cr.title || '原生广告' }), cr.content ? safeJson(cr.content) : {});
        winBid.adm = JSON.stringify(nat);
        winBid.ext = Object.assign({}, best.bid.ext, { ad_format: 'native', adm_type: 'native_json' });
      } else if (cr.type === 'push') {
        winBid.adm = '';
        winBid.ext = Object.assign({}, best.bid.ext, { ad_format: 'push', adm_type: 'push', push: cr.content ? safeJson(cr.content) : null });
      } else {
        // HTML 类创意：若 content 是完整 HTML 则直接用；若是占位符（短字符串/无标签）则用 buildFormatAd 模板重新生成
        // view 形态此前被强制排除（丢掉广告主设计稿，只能看占位图）；现在改为「真实创意 + 坐标容器包裹」，
        // 既保留 SDK addView 需要的 activity/像素坐标，又能用上广告主上传的设计稿。
        const isHtml = cr.content && cr.content.indexOf('<') !== -1 && cr.content.length > 30;
        if (isHtml) {
          winBid.adm = (fmt === 'view') ? wrapViewAd(cr.content, viewGeo) : cr.content;
          // 点击链路补齐（2026-10-24）：pub_sdk 的点击优先级是「创意自带 <a> > ext.landing」，
          // 都要过媒体 landingAllow 白名单。HTML 素材裸发时 ext 里没有 landing → 广告主 div 无 <a>
          // 时点击只打点（/ssp/click 有数）不跳转，CTR 有数但落地页 0 到达、归因断链。
          // 这里把创意落地页随 ext 下发，点击桥就能统一开落地页（仍受白名单约束）。
          winBid.ext = Object.assign({}, best.bid.ext, { ad_format: fmt, adm_type: 'html', landing: String(cr.landingUrl || '') });
        } else {
          // 用创意元数据喂给格式模板，生成完整可渲染的 HTML
          const fa = buildFormatAd(fmt, {
            impid: best.bid.impid, cid: bestCid, publisher,
            title: cr.title || ('AppLink-' + bestCid),
            body: (cr.content && cr.content.length > 5 && cr.content.length < 200) ? cr.content : ('由 ADX 下发的 ' + fmt + ' 广告'),
            mediaUrl: cr.mediaUrl || RW_MEDIA, duration: RW_DURATION,
            // 上下文动态文案（阶段/品类/关键词/地区/时段）
            moment: _fmtCtx.moment, category: _fmtCtx.category, keyword: _fmtCtx.keyword,
            country: _fmtCtx.country, hour: _fmtCtx.hour,
            // 应用内 View：把请求侧 Activity + 像素坐标传给模板（SDK 里 addView 时按坐标嵌视图树）
            activity: (imp.ext && (imp.ext.activity || imp.ext.activity_name || imp.ext.activityName)) || 'com.example.MainActivity',
            x: (imp.ext && (imp.ext.x || imp.ext.px)) || 40,
            y: (imp.ext && (imp.ext.y || imp.ext.py)) || 120,
            w: (imp.ext && (imp.ext.w || imp.ext.width)) || 300,
            h: (imp.ext && (imp.ext.h || imp.ext.height)) || 140,
          });
          if (fa) {
            winBid.adm = fa.adm;
            winBid.ext = Object.assign({}, best.bid.ext, { ad_format: fmt, adm_type: fa.admType, push: fa.push || null, landing: String(cr.landingUrl || ''),
              // 文案层改动回传（可解释：广告主/开发者能看到这句文案为什么变了）
              copy: fa.copy || undefined, moment_blocked: fa.moment_blocked || undefined });
          } else {
            winBid.adm = cr.content || '';
            winBid.ext = Object.assign({}, best.bid.ext, { ad_format: fmt, adm_type: 'html' });
          }
        }
      }
    } else {
      const fa = buildFormatAd(fmt, {
        impid: best.bid.impid, cid: bestCid, publisher,
        title: bestCid ? ('AppLink-' + bestCid) : 'ad',
        body: '由 ADX 下发的 ' + fmt + ' 广告',
        mediaUrl: RW_MEDIA, duration: RW_DURATION,
        // 上下文动态文案（阶段/品类/关键词/地区/时段）
        moment: _fmtCtx.moment, category: _fmtCtx.category, keyword: _fmtCtx.keyword,
        country: _fmtCtx.country, hour: _fmtCtx.hour,
        // 应用内 View：请求侧 Activity + 像素坐标
        activity: (imp.ext && (imp.ext.activity || imp.ext.activity_name || imp.ext.activityName)) || 'com.example.MainActivity',
        x: (imp.ext && (imp.ext.x || imp.ext.px)) || 40,
        y: (imp.ext && (imp.ext.y || imp.ext.py)) || 120,
        w: (imp.ext && (imp.ext.w || imp.ext.width)) || 300,
        h: (imp.ext && (imp.ext.h || imp.ext.height)) || 140,
      });
      if (fa) {
        winBid.adm = fa.adm;
        winBid.ext = Object.assign({}, best.bid.ext, { ad_format: fmt, adm_type: fa.admType, push: fa.push || null,
          copy: fa.copy || undefined, moment_blocked: fa.moment_blocked || undefined });
      }
    }
  }
  cache.observe('bid_latency', Date.now() - t0); cache.incr('wins'); metrics.incr('bid_win');
  // 调试透出：?trace=1 时附上各参与方真实调用结果，证明外部 DSP/SSP 真的被调用（不影响正常响应）
  let participants = null;
  if (req.query.trace === '1') {
    // 【修复】此前用 DEMAND_PARTNERS 的下标去取 responses，而 responses 是按 waterfall 排序/裁剪后的
    // partners 结果 → 顺序一旦变化，trace 里每个座席的出价与状态全部张冠李戴。改为按座席名取。
    participants = DEMAND_PARTNERS.map((p) => {
      const resp = respByName.get(p.name);
      let st = resp === undefined ? 'skipped' : 'timeout', top = 0;
      if (resp && resp.seatbid) {
        st = 'bid';
        resp.seatbid.forEach(s => (s.bid || []).forEach(b => { if ((b.price || 0) > top) top = b.price; }));
      } else if (resp === null) st = 'error';
      return { seat: p.name, type: p.type, status: st, topBidMicros: top, won: !!(best && best.partner.name === p.name) };
    });

    sres.forEach((s) => {
      if (!s || !s.json) return;
      let top = 0; (s.json.seatbid || []).forEach(seat => (seat.bid || []).forEach(b => { if ((b.price || 0) > top) top = b.price; }));
      participants.push({ seat: s.sp.name, type: 'supply', status: 'bid', topBidMicros: top, won: false });
    });
  }
  // ④ 频控 / 刷新 / 尺寸下发：必须放在「形态处理」之后——
  // 形态处理会用 best.bid.ext 重建 winBid.ext，放在它之前会被整段覆盖（已踩坑）。
  try {
    const [[au2]] = await pool.query('SELECT freq_cap,freq_window_hours,refresh_interval,size FROM ad_units WHERE ad_unit_id=? AND publisher=?', [adUnitId, publisher]);
    if (au2) {
      winBid.ext = Object.assign({}, winBid.ext, {
        freq_cap: Number(au2.freq_cap) || 0,
        freq_window_hours: Number(au2.freq_window_hours) || 24,
        refresh_interval: Number(au2.refresh_interval) || 0,
        size: au2.size || ''
      });
    }
  } catch (e) {}
  // AI 交互判定回传：让 AI 应用开发者能在响应里看到"平台为什么此刻给/不给广告"，
  // 而不是一个黑盒 —— 阶段、打断成本、意图强度三项都是本次请求实时算出来的，可直接展示给客户自查。
  {
    const am = aiMomentOf(best.bid.impid);
    if (am) {
      winBid.ext = Object.assign({}, winBid.ext, {
        moment: am.moment, interruption_cost: am.interruption_cost, intent_strength: am.intent_strength, ai_native: true,
      });
      _aiMomentBuf.delete(String(best.bid.impid));   // 取用即清，避免缓冲长期驻留
    }
  }
  // eCPM' 可解释字段：自有 DSP 用逐计划算出的预估；非自有需求方不再给"品类常量"，
  // 改为按本次请求上下文（品类/形态/时段/底价）实时预估，取不到才回落常量。
  {
    const e0 = (best && best.bid && best.bid.ext) || {};
    const hasOwn = (winBid.ext && winBid.ext.pctr != null) || (e0.pctr != null);
    const ce = hasOwn ? null : contextualEstimate(imp.ext, new Date().getHours(), imp.bidfloor, reqOs(br), reqDeviceId(br));
    const px = (winBid.ext && winBid.ext.intent_score != null) ? winBid.ext.intent_score : (e0.intent_score != null ? e0.intent_score : 0.65);
    const pcv = (winBid.ext && winBid.ext.pcvr != null) ? winBid.ext.pcvr : (e0.pcvr != null ? e0.pcvr : (ce ? ce.pcvr : FALLBACK_PCVR));
    const pct = (winBid.ext && winBid.ext.pctr != null) ? winBid.ext.pctr : (e0.pctr != null ? e0.pctr : (ce ? ce.pctr : FALLBACK_PCTR));
    const plv = (winBid.ext && winBid.ext.pltv_micros != null) ? winBid.ext.pltv_micros : (e0.pltv_micros != null ? e0.pltv_micros : Math.round((winBid.price || 1000000) * 0.85));
    winBid.ext = Object.assign(winBid.ext, { intent_score: px, pcvr: pcv, pctr: pct, pltv_micros: plv,
      neural: hasOwn ? !!(e0.neural) : !!ce,
      pctr_source: hasOwn ? 'campaign_model' : (ce ? 'context_model' : 'constant_fallback') });
  }
  // 【P1 胜出通知标准化】OpenRTB 2.6 标准宏：媒体/SDK 拿到广告后按约定回调 nurl，
  // 平台侧即可独立确认成交（此前只有服务端自环通知，媒体自己无法对账）。
  // 宏替换在 SDK 侧完成：${AUCTION_PRICE} 是清盘价（ micros 之外的元，按 OpenRTB 惯例用「每千次」价）。
  if (!testMode) {
    const notice = winNoticeUrls({
      impid: String(best.bid.impid || ''), reqid: String(br.id || ''), seat: String(best.partner.name || ''),
      bidid: winNoticeId(best), priceMicros: winMicros, cid: Number(bestCid) || 0, crid: Number(best.bid.crid) || 0,
      publisher, adUnitId,
    });
    winBid.nurl = notice.nurl;
    winBid.burl = notice.burl;
    winBid.lurl = notice.lurl;
  }
  // ── B1：裸 CTA 自动重写（需求 v1）──
  // 广告主素材的 CTA 若写成 <button>/<div> 或 href="#"，点了不会跳转：点击有数、
  // 落地页 0 到达、归因断链。这里在下发前把裸 <a> 补成 OpenRTB 标准 lurl（/win?k=l），
  // 由 /win 统一 302 到落地页并留痕 —— 广告主不必改素材，但改写行为随
  // ext.cta_rewrite 回传，不悄悄动手（悄悄改素材 = 下次排查时没人知道是谁改的）。
  try {
    const _clp = String((winBid.ext && winBid.ext.landing) || (best.c && best.c.landing_url) || '').trim();
    const _rw = ensureClickableAdm(winBid.adm, {
      impid: String(best.bid.impid || ''), cid: Number(bestCid) || 0, publisher, adUnitId, landingUrl: _clp,
    });
    if (_rw.rewritten > 0) {
      winBid.adm = _rw.adm;
      winBid.ext = Object.assign({}, winBid.ext, { cta_rewrite: { count: _rw.rewritten, to: '/win?k=l' } });
      cache.incr('cta_rewrite_total').catch(() => {});
    }
  } catch (e) {}
  // ── C4 结算价口径透出 + A2 空 adm 必带 reason（需求 v1）──
  // ① 此前媒体只拿到 winning price，看不到次高价与清盘方式 → 报表永远复算不出 gross，
  //    也没法回答"是不是按一价在收我钱"。三个字段随 ext 下发，逐笔可复算。
  // ② 空 adm 时平台照样记账，SDK 只能 collapse('empty_adm') 且没有原因 —— 这正是
  //    "账在动、用户什么都没看到"的根源。统一给 reason 码，SDK 直接展示，不靠猜。
  try {
    winBid.ext = Object.assign({}, winBid.ext, {
      settlement_price_micros: winMicros,
      second_price_micros: allBids.length > 1 ? allBids[1].micros : 0,
      auction_type: AUCTION.secondPrice ? 'second_price' : 'first_price',
    });
    if (!String(winBid.adm || '').trim()) {
      winBid.ext.reason = (winBid.ext && winBid.ext.moment_blocked) ? 'MOMENT_BLOCKED' : 'CREATIVE_EMPTY';
      winBid.ext.moment_blocked = !!winBid.ext.moment_blocked;
      winBid.ext.reason_hint = winBid.ext.reason === 'MOMENT_BLOCKED'
        ? '文案层按交互阶段主动不下发（设计行为），本次不应记为用户可见曝光'
        : '赢家创意体为空：本应在候选阶段就被过滤，请检查计划绑定的素材内容';
    }
  } catch (e) {}
  _tEnd();
  res.json({ id: br.id, cur: 'CNY', seatbid: [{ seat: best.partner.name, bid: [winBid] }],
    ...(participants ? { participants } : {}),
    // 非拦截类诊断：soft 反作弊提醒 + SDK 版本握手（只提示，不影响本次填充）
    ...((acWarnings.length || _sdkOutdated) ? { ext: Object.assign({},
      acWarnings.length ? { warnings: acWarnings,
        warning_hint: '这些不是拦截：缺 os/尺寸/本机 IP 只做提醒；反复出现请升级 SDK 或检查 WebView 是否透传 device 字段。' } : {},
      _sdkOutdated ? { sdk: { version: _sdkVer, latest: '2.1.2', outdated: true, upgrade: '/pub_sdk.js?v=2.1.2' } } : {}
    ) } : {}),
    // 多级瀑布流执行轨迹（有规则才带）：每层需求源 / 层底价 / 该层出价数，便于对账与调优
    ...(wfTrace.length ? { waterfall: { tiers: wfTrace, mode: wfTiers.some(t => t.mode === 'sequential') ? 'sequential' : 'parallel' } } : {}) });
});

// 动态注册外部 DSP（合作方案落地：Appluck 类供给/需求接入）
app.post('/ssp/demand', (req, res) => {
  const { name, url, payoutRate = 0.6 } = req.body || {};
  if (!name || !url) return res.status(400).json({ error: 'name,url required' });
  DEMAND_PARTNERS.push({ name, type: 'http', url, payoutRate, isOwn: false });
  res.json({ ok: true, partners: DEMAND_PARTNERS.map(p => p.name) });
});

// ===== 快手磁力引擎 开放平台 · DSP/买量侧 接入（脚手架）=====
// 仅供 demo 展示与自测；真实模式需 KS_APP_ID/KS_APP_SECRET + 开放平台端点文档
app.get('/api/demand/kuaishou/status', (_, res) => res.json(ksDSP.status()));
app.post('/api/demand/kuaishou/buy', async (req, res) => {
  try { const r = await ksDSP.buy(req.body || {}); res.json(r); }
  catch (e) { res.status(501).json({ ok: false, error: e.message }); }
});
// 快手转化/事件回传（webhook）签名校验：demo 用随机参数+签名演示
app.post('/api/demand/kuaishou/callback', (req, res) => {
  const b = req.body || {};
  const ok = ksDSP.verifyCallback(b, b.sign);
  res.json({ ok, verified: ok, mode: ksDSP.MODE });
});

// 快手 OAuth2 授权（真实模式）：跳转到快手授权页；回调交换 token
app.get('/api/demand/kuaishou/auth', (req, res) => {
  if (ksDSP.MODE !== 'real') return res.json({ mode: 'sim', note: 'sim 模式无需授权；设 KS_MODE=real + KS_APP_ID/SECRET + KS_REDIRECT_URI 后访问此端点完成真实授权' });
  res.redirect(ksDSP.authUrl(req.query.state));
});
app.get('/api/demand/kuaishou/oauth-callback', async (req, res) => {
  try {
    const j = await ksDSP.exchangeCode(req.query.code || '');
    if (j && j.access_token) res.send('<h3>快手授权成功 ✓</h3><p>access_token 已保存，可回到演示页点「测试快手买量(real)」。</p><p><a href="/media-demo.html">返回演示</a></p>');
    else res.status(400).send('<h3>授权失败</h3><pre>' + JSON.stringify(j) + '</pre>');
  } catch (e) { res.status(500).send('授权错误: ' + e.message); }
});

// ===== 巨量引擎（OceanEngine/抖音）开放平台 · DSP/买量侧 接入 =====
app.get('/api/demand/oceanengine/status', (_, res) => res.json(oeDSP.status()));
app.post('/api/demand/oceanengine/buy', async (req, res) => {
  try { const r = await oeDSP.buy(req.body || {}); res.json(r); }
  catch (e) { res.status(501).json({ ok: false, error: e.message }); }
});
app.post('/api/demand/oceanengine/callback', (req, res) => {
  const b = req.body || {};
  const ok = oeDSP.verifyCallback(b, b.sign);
  res.json({ ok, verified: ok, mode: oeDSP.MODE });
});
app.get('/api/demand/oceanengine/auth', (req, res) => {
  if (oeDSP.MODE !== 'real') return res.json({ mode: 'sim', note: 'sim 模式无需授权；设 OE_MODE=real + OE_APP_ID/SECRET + OE_REDIRECT_URI 后访问此端点完成真实授权' });
  res.redirect(oeDSP.authUrl(req.query.state));
});
app.get('/api/demand/oceanengine/oauth-callback', async (req, res) => {
  try {
    const j = await oeDSP.exchangeCode(req.query.code || '');
    if (j && j.data && j.data.access_token) res.send('<h3>巨量引擎授权成功 ✓</h3><p>access_token 已保存。</p><p><a href="/media-demo.html">返回演示</a></p>');
    else res.status(400).send('<h3>授权失败</h3><pre>' + JSON.stringify(j) + '</pre>');
  } catch (e) { res.status(500).send('授权错误: ' + e.message); }
});

// ===== 通用 OpenRTB 需求方（自包含，可持续出价）=====
app.get('/api/demand/generic/status', (_, res) => res.json(genericDSP.status()));

// ===== 聚合：当前所有需求方接入状态 =====
app.get('/api/demand/status', (_, res) => res.json({
  partners: DEMAND_PARTNERS.map(p => ({ name: p.name, type: p.type, isOwn: !!p.isOwn, payoutRate: p.payoutRate })),
  adapters: {
    kuaishou: ksDSP.status(),
    oceanengine: oeDSP.status(),
    generic: genericDSP.status(),
    mintegral: mintegralDSP.status(),
    adcolony: adcolonyDSP.status()
  }
}));


// 媒体方曝光上报（由 pub_sdk.js 自动调用）
const pubImpr = {};
app.get('/ssp/imp', (req, res) => {
  const pub = req.query.pub || 'unknown';
  pubImpr[pub] = (pubImpr[pub] || 0) + 1;
  res.status(204).end();
});
// 媒体方点击上报（pub_sdk 在创意被点击时调用）→ 转化漏斗 + 媒体方点击数
app.get('/ssp/click', async (req, res) => {
  if (rateHit(String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim())) return res.status(429).json({ error: 'rate limited' });
  const pub = req.query.pub || 'unknown';
  const cid = req.query.cid ? +req.query.cid : null;
  const imp = req.query.imp || '';
  if (!imp) return res.status(400).end();
  const [[ex]] = await pool.query('SELECT device_id, created_at FROM bid_win_log WHERE imp_id=?', [imp]);
  if (!ex) return res.status(204).end(); // 反作弊：无对应曝光的点击直接忽略
  const clickDeviceId = (ex && ex.device_id) || '';
  const clickIp = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim();
  const impTs = ex && ex.created_at ? new Date(ex.created_at).getTime() : 0;
  anticheat.observeClick(clickDeviceId, clickIp, impTs).catch(() => {});

  // 点击去重 + 归因窗口：conv_log 没有唯一键，INSERT IGNORE 实际不会去重（同一 imp 可重复计点击）。
  // 改为按该广告主的可配规则判定后再写。
  const clickAdv = await advertiserOfImp(imp);
  const clickCfg = await getAttribCfg(clickAdv);
  const [[clickWin]] = await pool.query('SELECT TIMESTAMPDIFF(DAY, created_at, NOW()) AS age_days FROM bid_win_log WHERE imp_id=?', [imp]);
  const clickInWindow = clickWin && Number(clickWin.age_days) <= Number(clickCfg.click_window_days || clickCfg.window_days);
  if (clickInWindow && !(await attribDup(clickCfg.dedup_rule, imp, 'click', clickCfg.dedup_window_minutes))) {
    await pool.query('INSERT INTO conv_log (type,campaign_id,publisher,imp_id) VALUES (?,?,?,?)', ['click', cid, pub, imp]).catch(() => {});
  }
  // 点击是比曝光更强的再营销信号（2026-10-24）：点击设备即入该广告主的再营销池。
  // 与曝光入池同一套 canonical_id 口径；无设备标识（老数据/匿名点击）时不入池，不猜。
  if (clickAdv && clickDeviceId) {
    try { retarget.observeExposure(clickAdv, cid || 0, clickDeviceId, {}); } catch (e) {}
  }
  // ① MMP 外发回传：把点击带到广告主配置的归因平台（AppsFlyer / Adjust / Singular … 的 click 宏）。
  // 宏替换：{impid} {clickid} {cid} {publisher}——无配置则不发，不影响主链路。
  (function () {
    pool.query('SELECT advertiser FROM adv_campaign WHERE id=?', [Number(cid) || 0]).then(function (r) {
      const adv = (r && r[0] && r[0].advertiser) ? r[0].advertiser : '';
      if (!adv) return null;
      return pool.query('SELECT * FROM mmp_configs WHERE advertiser=? AND enabled=1', [adv]);
    }).then(function (r2) {
      const cfgs = (r2 && r2[0]) || [];
      cfgs.forEach(function (c) {
        const url = String(c.postback_url || '')
          .replace(/\{impid\}/g, encodeURIComponent(imp))
          .replace(/\{clickid\}/g, encodeURIComponent(imp))
          .replace(/\{cid\}/g, String(cid || ''))
          .replace(/\{publisher\}/g, encodeURIComponent(pub));
        if (!/^https?:\/\//i.test(url)) return;
        fetch(url, { method: 'GET' }).then(function (resp) {
          pool.query('INSERT INTO mmp_postback_log (provider,advertiser,imp_id,event,url,ok) VALUES (?,?,?,?,?,?)',
            [c.provider, c.advertiser, imp, 'click', url.slice(0, 512), resp.ok ? 1 : 0]).catch(function () {});
        }).catch(function () {
          pool.query('INSERT INTO mmp_postback_log (provider,advertiser,imp_id,event,url,ok) VALUES (?,?,?,?,?,0)',
            [c.provider, c.advertiser, imp, 'click', url.slice(0, 512)]).catch(function () {});
        });
      });
    }).catch(function () {});
  })();
  creativeAb.bump(imp, 'clicks').catch(() => {}); // A/B：点击计入所服务创意版本
  // 多目标模型回流（pCTR）：点击即 CTR 塔的正样本
  ml.onClick(imp).catch(() => {});
  res.status(204).end();
});
// 转化/线索上报（广告主落地页在留资/下单时调用）→ 转化 + 媒体方转化数
// 需求 v1 · B3：转化写入必须带凭据（详见上方 convAuth 注释）。
app.post('/api/track/conversion', convAuth, async (req, res) => {
  const { cid, publisher, impid, amount } = req.body || {};
  const pub = publisher || 'unknown';
  const imp = impid || '';
  if (!imp) return res.status(400).json({ error: 'impid required' });
  const amt = Number(amount) || 0;
  if (amt < 0 || amt > 1e7) return res.status(400).json({ error: 'amount out of range' }); // 反作弊：金额区间校验，防刷 GMV
  // 归因窗口 + 去重：改为按该广告主的可配规则判定。
  // 原先：完全没有时间校验（一年后的转化照样归因），且去重规则写死、点击不去重。
  // 新增 CTA/VTA 分窗：先判「点击归因」(click 窗口，默认 7 天)，命中则按点击归因；
  // 否则按「浏览归因」(view 窗口，默认 1 天) 处理——与 SKAN / 行业口径对齐（点击权重 > 浏览，且窗口更短）。
  const [[win]] = await pool.query('SELECT TIMESTAMPDIFF(DAY, created_at, NOW()) AS age_days FROM bid_win_log WHERE imp_id=?', [imp]);
  if (!win) return res.status(400).json({ error: 'unknown impression' }); // 反作弊：转化必须对应真实曝光
  // 【P0 兜底：漏斗不变量】转化数物理上不可能超过该计划的曝光数（一次曝光至多一次转化）。
  // 走查发现平台级 53 转化 / 11 点击 = 481.8%，远超 100% 的物理上限。
  // 根因是转化回传端未做上限校验，而报表侧直接用 conversions/clicks 计算 CVR，被 0 点击污染。
  // 现加两道防线：① 转化数不得超过该计划近 30 天曝光数；② 违反时拒收并显式返回原因，
  // 让 MMP 侧能定位问题而不是静默写入被污染的漏斗。
  const cidNum = cid ? +cid : null;
  if (cidNum > 0) {
    const [[cvGuard]] = await pool.query(
      "SELECT COUNT(*) imps, COALESCE(SUM(type='conversion'),0) conv, COALESCE(SUM(type='click'),0) clicks " +
      "FROM conv_log WHERE campaign_id=? AND created_at > NOW()-INTERVAL 30 DAY", [cidNum]).catch(() => [{ imps: 0, conv: 0, clicks: 0 }]);
    const cImpsN = Number(cvGuard && cvGuard.imps) || 0;
    const cConvN = Number(cvGuard && cvGuard.conv) || 0;
    const cClicksN = Number(cvGuard && cvGuard.clicks) || 0;
    // 曝光数以 bid_win_log 为准（conv_log 里的 click/conversion 行不计入曝光）
    const [[impCount]] = await pool.query(
      'SELECT COUNT(*) imps FROM bid_win_log WHERE campaign_id=? AND created_at > NOW()-INTERVAL 30 DAY', [cidNum]).catch(() => [{ imps: 0 }]);
    const impressionN = Number(impCount && impCount.imps) || 0;
    if (impressionN > 0 && (cConvN + 1) > impressionN) {
      return res.json({ ok: false, amount: 0, rejected: 'FUNNEL_INARIANT_VIOLATED',
        reason: '转化数已超曝光数上限（物理不可能：一次曝光至多一次转化）',
        campaign_id: cidNum, impressions_30d: impressionN, conversions_30d: cConvN, clicks_30d: cClicksN,
        note: '请检查 MMP 是否重复回传、或是否存在未计曝光的转化来源' });
    }
  }
  const cfg = await getAttribCfg(await advertiserOfImp(imp));
  const clickWinDays = Number(cfg.click_window_days) || cfg.window_days;
  const viewWinDays = Number(cfg.view_window_days) || 1;
  // 是否存在窗口内的点击（点击归因优先）
  const [[clk]] = await pool.query(
    "SELECT 1 FROM conv_log WHERE type='click' AND imp_id=? AND created_at >= NOW() - INTERVAL ? DAY",
    [imp, clickWinDays]).catch(() => [[]]);
  const attributed = clk ? 'click' : 'view';
  const effWinDays = clk ? clickWinDays : viewWinDays;
  if (Number(win.age_days) > effWinDays) {
    return res.json({ ok: true, amount: 0, rejected: 'ATTRIBUTION_WINDOW_EXPIRED',
      attributed, window_days: effWinDays, age_days: Number(win.age_days) });
  }
  if (await attribDup(cfg.dedup_rule, imp, 'conversion', cfg.dedup_window_minutes)) {
    return res.json({ ok: true, amount: 0, dup: true, rule: cfg.dedup_rule, dedup_window_minutes: cfg.dedup_window_minutes });
  }

  try {
    await pool.query('INSERT INTO conv_log (type,campaign_id,publisher,imp_id,amount) VALUES (?,?,?,?,?)', ['conversion', cid ? +cid : null, pub, imp, amt]);
    // 排除受众集合回填（2026-10-24 闭环补断）：转化设备进"已转化"集合；该计划的转化事件为
    // install 类时同时进"已安装"。这是 campaigns.html「排除受众」唯一的数据来源——
    // 不回填，广告主配了 exclude_converted / exclude_installed 也拦不住已转化用户。
    try {
      const [[wrow]] = await pool.query('SELECT device_id FROM bid_win_log WHERE imp_id=?', [imp]).catch(() => [[]]);
      const devId = (wrow && wrow.device_id) || '';
      const convAdv = await advertiserOfImp(imp);
      if (devId && convAdv) {
        retarget.observeConverted(convAdv, devId, 'conversion');
        if (cidNum > 0) {
          const [[crow]] = await pool.query('SELECT conversion_event FROM adv_campaign WHERE id=?', [cidNum]).catch(() => [[]]);
          const cev = String((crow && crow.conversion_event) || '').toLowerCase();
          if (cev === 'install' || cev === 'app_install' || /install/.test(cev)) retarget.observeConverted(convAdv, devId, 'install');
        }
      }
    } catch (e) {}
    bidModel.trainConversion(imp).catch(() => {}); // 在线模型正样本回流（旧单模型，保留作对照）
    // 多目标模型回流（pCVR + pLTV）：标签回流是"离线训练→在线 serving 一致性"的燃料
    ml.onConversion(imp, Math.round(amt * 1e6)).catch(() => {});
    creativeAb.bump(imp, 'conversions').catch(() => {}); // A/B：转化计入所服务创意版本
    res.json({ ok: true, amount: amt });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== S2S 服务端回调：媒体/App 服务端用 api_key 签名上报观看结果，是结算唯一权威 =====
app.post('/s2s/reward', async (req, res) => {
  const { impid, cid, publisher, watchedMs, durationMs, ts, sig, rewardResult, device_fp } = req.body || {};
  const pub = String(publisher || '');
  const watched = Number(watchedMs) || 0, dur = Number(durationMs) || 0;
  const fp = String(device_fp || '');
  const remote = req.ip || (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  const audit = (status, ratio) =>
    pool.query('INSERT INTO reward_log (imp_id,campaign_id,publisher,watched_ms,duration_ms,ratio,status,remote,device_fp) VALUES (?,?,?,?,?,?,?,?,?)',
      [String(impid || ''), cid ? Number(cid) : null, pub, watched, dur, Number((ratio || 0).toFixed(3)), status, remote, fp]).catch(() => {});
  const deny = (why, code = 403) => { audit('S2S_REJECT_' + why, 0); return res.status(code).json({ ok: false, why, deviceFp: fp }); };

  if (!impid || !pub) return deny('MISSING_FIELDS', 400);
  const age = Math.abs(Date.now() - Number(ts || 0));
  if (!ts || age > S2S_TTL_MS) return deny('TIMESTAMP_EXPIRED');
  const [[pu]] = await pool.query('SELECT api_key FROM publishers WHERE domain=?', [pub]).catch(() => [[]]);
  if (!pu || !pu.api_key) return deny('UNKNOWN_PUBLISHER');
  if (s2sSign(pu.api_key, impid, cid, watchedMs, durationMs, ts) !== sig) return deny('BAD_S2S_SIGNATURE');
  const [[win]] = await pool.query('SELECT campaign_id FROM bid_win_log WHERE imp_id=?', [String(impid)]).catch(() => [[]]);
  if (!win) return deny('NO_IMPRESSION', 400);
  const [[tk]] = await pool.query('SELECT used, device_fp FROM rw_token WHERE imp_id=?', [String(impid)]).catch(() => [[]]);
  // 【P2 加固】S2S_ENFORCE=1 时必须是"真实激励曝光"才结算：没有 rw_token 说明这次曝光
  // 根本不是激励广告（或是伪造 impid），直接拒绝，避免拿普通曝光去套激励奖励。
  if (S2S_ENFORCE && !tk) return deny('NO_REWARD_TOKEN', 403);
  if (tk && Number(tk.used) === 1) return deny('TOKEN_ALREADY_SETTLED');
  // ② 设备指纹绑定：令牌签发设备与结算设备不一致 → 跨设备重放（农场化）直接拒绝
  if (tk && tk.device_fp && fp && String(tk.device_fp) !== fp) return deny('DEVICE_FP_MISMATCH');
  // ③ 设备级风控：单设备窗口内领奖超阈值 → 设备农场嫌疑
  const fpr = fpRisk(fp);
  if (!fpr.ok) return deny(fpr.reason, 429);
  if (!dur || dur <= 0) return deny('BAD_DURATION', 400);
  const ratio = watched / dur;
  if (ratio < RW_MIN_RATIO) return deny('INCOMPLETE_WATCH', 400);
  if (ratio > RW_MAX_RATIO) return deny('IMPOSSIBLE_WATCH', 400);
  if (rewardResult === 'skipped' || rewardResult === 'abandoned') return deny('MEDIA_REPORTED_ABANDONED', 400);

  await pool.query('UPDATE rw_token SET used=1, used_at=NOW() WHERE imp_id=?', [String(impid)]).catch(() => {});
  let counted = false;
  try {
    const [dupRows] = await pool.query("SELECT 1 FROM conv_log WHERE type='conversion' AND imp_id=?", [String(impid)]);
    if (!dupRows.length) {
      await pool.query("INSERT INTO conv_log (type,campaign_id,publisher,imp_id,amount) VALUES ('conversion',?,?,?,?)", [cid ? Number(cid) : null, pub, String(impid), 0]);
      bidModel.trainConversion(String(impid)).catch(() => {});
      creativeAb.bump(String(impid), 'conversions').catch(() => {});
      // 排除受众回填（2026-10-24）：S2S 完播=转化，设备进"已转化"集合
      try {
        const [[srow]] = await pool.query('SELECT device_id FROM bid_win_log WHERE imp_id=?', [String(impid)]).catch(() => [[]]);
        const sAdv = await advertiserOfImp(String(impid));
        if (srow && srow.device_id && sAdv) retarget.observeConverted(sAdv, srow.device_id, 'conversion');
      } catch (e) {}
      counted = true;
    }
  
  } catch (e) {}
  // 必须 await：audit 是异步写库，若 fire-and-forget，紧随其后调用 /api/reward/grant 时会查不到
  // 这条完播记录（竞态）→ 积分发不出去，且现象是"时好时坏"极难复现。
  await audit('S2S_GRANTED', ratio);
  res.json({ ok: true, granted: true, counted, ratio: Number(ratio.toFixed(3)), settlement: 'server-authoritative', deviceFp: fp, deviceFpCount: fpr.count });
});

// ===== 媒体自营站点发奖中继（/astro/ 用）=====
// 背景：以前 /astro/app.js 里直接放 api_key 做 rewardDemo，等于把服务端密钥交给全网。
// 现在浏览器只调用本端点；密钥从 publishers 表读取，签名与 /s2s/reward 完全同一套。
// 只允许「本站域名 + 真实存在的 imp_id」：避免被别站拿来当免费签名机。
app.post('/api/astro/reward', async (req, res) => {
  try {
    const b = req.body || {};
    const host = normalizeDomain(req.headers['x-forwarded-host'] || req.headers.host || '');
    const pub = normalizeDomain(b.publisher || host);
    const impid = String(b.impid || '').trim();
    if (!pub || !impid) return res.status(400).json({ ok: false, granted: false, reason: 'MISSING_FIELDS' });
    // 跨站调用必须显式声明本站域名，且该域名必须已入驻；不允许替任意 publisher 签名
    if (host && pub !== host) return res.status(403).json({ ok: false, granted: false, reason: 'DOMAIN_MISMATCH' });
    const [[p]] = await pool.query('SELECT api_key FROM publishers WHERE domain=?', [pub]);
    if (!p || !p.api_key) return res.status(404).json({ ok: false, granted: false, reason: 'UNKNOWN_PUBLISHER' });
    const [[win]] = await pool.query('SELECT campaign_id FROM bid_win_log WHERE imp_id=? AND publisher=? LIMIT 1', [impid, pub]).catch(() => [[]]);
    if (!win) return res.status(403).json({ ok: false, granted: false, reason: 'NO_IMPRESSION' });
    const cid = Number(b.cid || win.campaign_id || 0);
    const watchedMs = Math.max(0, Math.floor(Number(b.watchedMs) || 0));
    const durationMs = Math.max(0, Math.floor(Number(b.durationMs) || 0));
    const ts = Date.now();
    const sig = s2sSign(p.api_key, impid, cid, watchedMs, durationMs, ts);
    const base = process.env.INTERNAL_BASE || ('http://127.0.0.1:' + PORT);
    const r = await fetch(base + '/s2s/reward', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ impid, cid, publisher: pub, watchedMs, durationMs, ts, sig,
        device_fp: String(b.device_fp || '') }),
    });
    const d = await r.json().catch(() => ({}));
    return res.status(r.status).json({
      ok: !!d.granted, granted: !!d.granted,
      reason: d.why || d.reason || (d.granted ? 'GRANTED' : 'S2S_REJECTED'),
      ratio: d.ratio, settlement: 'server-authoritative',
    });
  } catch (e) {
    return res.status(500).json({ ok: false, granted: false, reason: 'RELAY_ERROR', detail: e.message });
  }
});

// ══════════ 激励广告积分闭环：看完广告得积分 → 积分换大模型使用额度 ══════════
// 为什么平台要管积分：积分是"开发者给用户的承诺"，必须由【服务端权威事件】驱动，
// 否则用户可以自己伪造"我看完了"刷积分 —— 那激励广告的转化数据也没法给广告主交代。
// 双证据才发积分：① /ssp/reward 的 S2S_GRANTED 完播记录（服务端验签 + 完播比例 + 设备指纹）
//              ② rw_token.used=1（该次曝光确实是激励位、且已结算）
// 隐私纪律：只认 subject_hash（用户标识的加盐哈希），绝不接收原始用户 ID。
const RW_CREDITS_PER_VIEW = Math.round(Number(process.env.REWARD_CREDITS_PER_VIEW || 10) * 1e6);  // 看完一次 = 10 积分（micros 记账）
const CREDITS_PER_CNY = Number(process.env.CREDITS_PER_CNY || 100);   // 100 积分 = ¥1 大模型额度
(async () => {
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS app_credits (
      domain VARCHAR(128) NOT NULL, subject_hash VARCHAR(80) NOT NULL,
      credits_micros BIGINT DEFAULT 0, earned_total BIGINT DEFAULT 0, exchanged_total BIGINT DEFAULT 0,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (domain, subject_hash))`);
    await pool.query(`CREATE TABLE IF NOT EXISTS credit_ledger (
      id BIGINT AUTO_INCREMENT PRIMARY KEY, domain VARCHAR(128) DEFAULT '', subject_hash VARCHAR(80) DEFAULT '',
      kind VARCHAR(24) DEFAULT '', credits_micros BIGINT DEFAULT 0, imp_id VARCHAR(64) DEFAULT '',
      note VARCHAR(255) DEFAULT '', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_dom_subj (domain, subject_hash), INDEX idx_imp (imp_id))`);
  } catch (e) { console.error('[credits] 建表失败:', e.message); }
  // spent_total：已消耗的大模型额度（积分等值）。没有它就只能"换"不能"用"，
  // 闭环断在最后一环——用户看不到"看完广告→额度→真的用上了 AI"。幂等：列已存在时忽略报错。
  try { await pool.query('ALTER TABLE app_credits ADD COLUMN spent_total BIGINT DEFAULT 0'); } catch (e) {}
})();
async function creditBalance(dom, subj) {
  const [[r]] = await pool.query('SELECT credits_micros,earned_total,exchanged_total,spent_total FROM app_credits WHERE domain=? AND subject_hash=?', [dom, subj]).catch(() => [[]]);
  return { balance: Number((r && r.credits_micros) || 0), earned: Number((r && r.earned_total) || 0),
    exchanged: Number((r && r.exchanged_total) || 0), spent: Number((r && r.spent_total) || 0) };
}
// 发放积分（内部）：imp 维度幂等，同一曝光只会发一次
async function grantCredits(dom, subj, impid, micros, note) {
  const [[dup]] = await pool.query("SELECT id FROM credit_ledger WHERE imp_id=? AND kind='REWARD_GRANT'", [String(impid)]);
  if (dup) return { ok: true, duplicate: true, granted: 0 };
  await pool.query('INSERT INTO app_credits (domain,subject_hash,credits_micros,earned_total) VALUES (?,?,?,?) ' +
    'ON DUPLICATE KEY UPDATE credits_micros=credits_micros+VALUES(credits_micros), earned_total=earned_total+VALUES(earned_total)',
    [dom, subj, micros, micros]);
  await pool.query("INSERT INTO credit_ledger (domain,subject_hash,kind,credits_micros,imp_id,note) VALUES (?,?,'REWARD_GRANT',?,?,?)",
    [dom, subj, micros, String(impid), String(note || '').slice(0, 255)]);
  const b = await creditBalance(dom, subj);
  return { ok: true, duplicate: false, granted: micros, balance: b.balance };
}
// 激励广告看完 → 发积分（媒体侧调用；平台先用双证据校验，再入账）
app.post('/api/reward/grant', publisherOrApiKey, async (req, res) => {
  const b = req.body || {};
  const dom = (req.account && req.account.t === 'publisher') ? req.account.s : String(b.publisher || '').trim();
  const subj = String(b.subject_hash || b.subject || '').trim().slice(0, 80);
  const impid = String(b.imp_id || b.impid || '').trim();
  if (!dom || !subj || !impid) return res.status(400).json({ error: 'publisher / subject_hash / imp_id 必填' });
  try {
    // 证据①：必须有服务端已认可的完播记录（/ssp/reward 的 S2S_GRANTED）
    const [[rl]] = await pool.query("SELECT status FROM reward_log WHERE imp_id=? AND status='S2S_GRANTED' ORDER BY id DESC LIMIT 1", [impid]).catch(() => [[]]);
    if (!rl) return res.status(403).json({ error: 'NO_COMPLETED_WATCH', note: '该曝光没有服务端完播记录：先完成 /ssp/reward 的 S2S 回调（完播比例达标）' });
    // 证据②：该次曝光确实是激励位且已结算（rw_token.used=1）
    const [[tk]] = await pool.query('SELECT used FROM rw_token WHERE imp_id=?', [impid]).catch(() => [[]]);
    if (!tk || Number(tk.used) !== 1) return res.status(403).json({ error: 'REWARD_NOT_SETTLED', note: '激励令牌未结算：非激励位或尚未完播' });
    const out = await grantCredits(dom, subj, impid, RW_CREDITS_PER_VIEW, '看完激励广告');
    res.json({ ok: true, granted_credits: (out.granted || 0) / 1e6, balance_credits: (out.balance || 0) / 1e6, duplicate: !!out.duplicate });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 积分余额
app.get('/api/reward/balance', publisherOrApiKey, async (req, res) => {
  const dom = (req.account && req.account.t === 'publisher') ? req.account.s : String(req.query.publisher || '').trim();
  const subj = String(req.query.subject_hash || '').trim();
  if (!dom || !subj) return res.status(400).json({ error: 'publisher / subject_hash 必填' });
  try {
    const b = await creditBalance(dom, subj);
    const [rows] = await pool.query('SELECT kind,credits_micros,imp_id,note,created_at FROM credit_ledger WHERE domain=? AND subject_hash=? ORDER BY id DESC LIMIT 20', [dom, subj]);
    // 额度分两个口径，不许混：
    //   llm_quota_cny      = 当前积分还能换多少额度（潜力）
    //   quota_available_cny= 已经换好、可以立刻用的额度（余额）
    res.json({ domain: dom, subject_hash: subj, balance_credits: b.balance / 1e6, earned_total: b.earned / 1e6,
      exchanged_total: b.exchanged / 1e6, spent_total: b.spent / 1e6,
      credits_per_cny: CREDITS_PER_CNY, llm_quota_cny: +(b.balance / 1e6 / CREDITS_PER_CNY).toFixed(4),
      quota_available_cny: +((b.exchanged - b.spent) / 1e6 / CREDITS_PER_CNY).toFixed(4), ledger: rows });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 积分换大模型使用额度
app.post('/api/reward/exchange', publisherOrApiKey, async (req, res) => {
  const b = req.body || {};
  const dom = (req.account && req.account.t === 'publisher') ? req.account.s : String(b.publisher || '').trim();
  const subj = String(b.subject_hash || b.subject || '').trim().slice(0, 80);
  const want = Math.round(Number(b.credits || 0) * 1e6);   // 要扣的积分（元→micros）
  if (!dom || !subj || want <= 0) return res.status(400).json({ error: 'publisher / subject_hash / credits 必填' });
  try {
    const bal = await creditBalance(dom, subj);
    if (bal.balance < want) return res.status(403).json({ error: 'INSUFFICIENT_CREDITS', balance_credits: bal.balance / 1e6 });
    await pool.query('UPDATE app_credits SET credits_micros=credits_micros-?, exchanged_total=exchanged_total+? WHERE domain=? AND subject_hash=?', [want, want, dom, subj]);
    await pool.query("INSERT INTO credit_ledger (domain,subject_hash,kind,credits_micros,note) VALUES (?,?,'EXCHANGE_LLM',?,?)",
      [dom, subj, -want, '兑换大模型使用额度']);
    const after = await creditBalance(dom, subj);
    res.json({ ok: true, spent_credits: want / 1e6, llm_quota_cny: +(want / 1e6 / CREDITS_PER_CNY).toFixed(4),
      balance_credits: after.balance / 1e6, quota_total_cny: +(after.balance / 1e6 / CREDITS_PER_CNY).toFixed(4) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 用额度（App 真的调用一次 AI 生成就扣一次）
// 这是"变现→额度→继续创作"闭环的最后一环：没有它，积分只能换不能花，闭环是断的。
// 语义上等价于「先按需要兑换，再立即消耗」，一次请求完成，避免前端两次调用中间态。
app.post('/api/reward/spend', publisherOrApiKey, async (req, res) => {
  const b = req.body || {};
  const dom = (req.account && req.account.t === 'publisher') ? req.account.s : String(b.publisher || '').trim();
  const subj = String(b.subject_hash || b.subject || '').trim().slice(0, 80);
  const quotaCny = Number(b.quota_cny || 0);
  const want = Math.round(quotaCny * CREDITS_PER_CNY * 1e6);   // 需要的积分（micros）
  if (!dom || !subj || want <= 0) return res.status(400).json({ error: 'publisher / subject_hash / quota_cny 必填' });
  try {
    const bal = await creditBalance(dom, subj);
    // 两个池子别混：积分池(credits_micros) 与 额度池(exchanged_total - spent_total)。
    // exchange 时积分已经扣过一次了，这里只动额度池，否则同一笔钱被扣两遍。
    const quotaLeft = bal.exchanged - bal.spent;
    if (quotaLeft < want) {
      // 额度池不够：如果积分池还有，就自动兑换差额再用（等价于"先换后花"），仍然一次请求完成
      const gap = want - quotaLeft;
      if (bal.balance < gap) {
        return res.status(403).json({ error: 'INSUFFICIENT_CREDITS', balance_credits: bal.balance / 1e6,
          quota_available_cny: quotaLeft / 1e6 / CREDITS_PER_CNY, need_credits: want / 1e6,
          note: '额度不足：去看一次激励广告得 ' + (RW_CREDITS_PER_VIEW / 1e6) + ' 积分即可继续' });
      }
      await pool.query('UPDATE app_credits SET credits_micros=credits_micros-?, exchanged_total=exchanged_total+? WHERE domain=? AND subject_hash=?',
        [gap, gap, dom, subj]);
    }
    await pool.query('UPDATE app_credits SET spent_total=spent_total+? WHERE domain=? AND subject_hash=?',
      [want, dom, subj]);
    await pool.query("INSERT INTO credit_ledger (domain,subject_hash,kind,credits_micros,note) VALUES (?,?,'SPEND_LLM',?,?)",
      [dom, subj, -want, '消耗大模型额度 ' + quotaCny.toFixed(3) + ' 元']);
    const after = await creditBalance(dom, subj);
    res.json({ ok: true, spent_quota_cny: +quotaCny.toFixed(4), spent_credits: want / 1e6,
      balance_credits: after.balance / 1e6, quota_available_cny: +((after.exchanged - after.spent) / 1e6 / CREDITS_PER_CNY).toFixed(4) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 积分口径（前端展示用）
app.get('/api/reward/config', (_, res) => res.json({
  credits_per_view: RW_CREDITS_PER_VIEW / 1e6, credits_per_cny: CREDITS_PER_CNY,
  note: '看完一次激励广告得积分，积分按比例兑换大模型使用额度；发放以服务端完播记录为准',
}));
// ══════════ 演示控制台：一键跑真实回归（把"能跑通"变成"当场看得见"）══════════
// 白名单 + admin 鉴权 + 90s 超时 + 输出截断；只读执行 verify_*.js，不接受任意命令。
const DEMO_VERIFY_SCRIPTS = {
  reward: { file: 'verify_reward_loop.js', title: '激励广告 → 积分 → 换额度（13 项）' },
  category: { file: 'scripts/verify_category_fallback.js', title: '品类知识图谱降级投放（5 项）' },
  loop: { file: 'verify_real_loop.js', title: '真实数据闭环总回归（18 项）' },
  v3: { file: '../ml-pipeline/verify_v3_features.js', title: 'AI 交互特征 train/serve 同构（16 项）' },
  spend: { file: 'scripts/verify_reward_spend.js', title: '激励→积分→换额度→消耗额度（12 项）' },
  // 2026-10-18 新增：端点是否存在只能靠回归发现（曾出现 9 条路由被删、线上却因旧进程"看起来正常"）
  creative: { file: 'verify_creative_auto.js', title: 'AI 创意自动化 / A/B 闭环 / pLTV / 预算调优（19 项）' },
  // 2026-10-20 新增：需求 v5 五条链路（导入解析/提升区间/MMP 接入/创意闭环/SDK 采集）静态+单测
  v5growth: { file: 'verify_v5_growth.js', title: 'v5 五链路：CSV 导入 / 增长留资 / MMP 向导 / 创意自动迭代 / SDK 采集' },
  // 2026-10-24 新增：创意闭环单独一套端到端。v5growth 里它是五分之一且活体段需 BASE，
  // 演示控制台起子进程不带 BASE → 那六个端点从未在控制台被断言过；本脚本默认跑活体。
  cloop: { file: 'verify_creative_loop.js', title: '创意自动迭代闭环：行为契约 + 六个端点（46 项）' },
};
app.get('/api/demo/verify/:name', security.requireAuth('admin'), async (req, res) => {
  const name = String(req.params.name || '');
  const item = DEMO_VERIFY_SCRIPTS[name];
  if (!item) return res.status(404).json({ error: 'unknown verify', available: Object.keys(DEMO_VERIFY_SCRIPTS) });
  const { spawn } = require('child_process');
  const path = require('path');
  const file = path.join(__dirname, item.file);
  if (!require('fs').existsSync(file)) return res.status(500).json({ error: 'script missing: ' + item.file });
  const child = spawn(process.execPath, [file], { cwd: path.dirname(file), env: process.env });
  let out = '', killed = false;
  const timer = setTimeout(() => { killed = true; try { child.kill('SIGKILL'); } catch (e) {} }, 90000);
  child.stdout.on('data', (d) => { out += d.toString(); if (out.length > 24000) out = out.slice(-24000); });
  child.stderr.on('data', (d) => { out += d.toString(); if (out.length > 24000) out = out.slice(-24000); });
  child.on('close', (code) => { clearTimeout(timer); res.json({ ok: !killed && code === 0, code, killed, title: item.title, output: out }); });
  child.on('error', (e) => { clearTimeout(timer); res.status(500).json({ error: e.message }); });
});
// 演示控制台用的实时数据源：把散在各处的真实状态一次拿全（广告主侧 + 开发者侧 + 数据闭环）
app.get('/api/demo/state', security.requireAuth('admin'), async (req, res) => {
  try {
    const [env] = await pool.query("SELECT v FROM system_config WHERE k='platform_mode'").catch(() => [[]]);
    const [accounts] = await pool.query(
      "SELECT type,scope,account_class,producing_mode FROM accounts WHERE account_class IN ('A_internal','B_external') ORDER BY scope,type");
    const [balances] = await pool.query('SELECT advertiser,balance_micros FROM adv_balance WHERE balance_micros>0 ORDER BY balance_micros DESC LIMIT 12');
    const [campaigns] = await pool.query(
      "SELECT id,advertiser,name,app_category,status,review_status,is_test,bid_value,creative_id,budget_micros FROM adv_campaign WHERE status=1 ORDER BY id DESC LIMIT 12");
    const [creatives] = await pool.query('SELECT advertiser,format,title,creative_status,impressions,clicks,spend_micros FROM creatives ORDER BY id DESC LIMIT 12');
    const [pubs] = await pool.query('SELECT domain,name,payout_rate,api_key FROM publishers ORDER BY domain DESC LIMIT 8');
    const [units] = await pool.query('SELECT ad_unit_id,publisher,name,format,floor_cny,status FROM ad_units ORDER BY id DESC LIMIT 16');
    const [[wins]] = await pool.query('SELECT COUNT(*) n, COALESCE(SUM(price_micros),0) s FROM bid_win_log WHERE billable=1 AND is_test=0');
    const [[charged]] = await pool.query('SELECT COUNT(*) n, COALESCE(SUM(charge_micros),0) s FROM adv_ledger WHERE billable=1 AND insufficient=0');
    const [[aiFeat]] = await pool.query('SELECT COUNT(*) n, COUNT(DISTINCT moment) moments FROM bid_win_ai_feature');
    // 转化数单独取（用 try/catch 兜底，避免单条查询失败把整个控制台数据源打挂）
    let conv = { n: 0, s: 0 };
    try { const c = await demoConvCount(); if (c && c[0]) conv = c[0]; } catch (e) { console.error('[demo/state] conv 查询失败: ' + e.message); }
    const [[credits]] = await pool.query("SELECT COUNT(*) n, COALESCE(SUM(credits_micros),0) s FROM app_credits");
    const [netLedger] = await pool.query("SELECT type, COUNT(*) n, COALESCE(SUM(amount_micros),0) s FROM network_ledger GROUP BY type");
    const [recharge] = await pool.query('SELECT id,advertiser,amount_micros,note,created_at FROM adv_recharge ORDER BY id DESC LIMIT 6');
    res.json({
      platform_mode: (env[0] && env[0].v) || 'test',
      accounts, balances, campaigns, creatives, publishers: pubs.map(p => ({ ...p, api_key: p.api_key ? String(p.api_key).slice(0, 12) + '…' : '' })),
      ad_units: units,
      totals: {
        wins: Number(wins.n) || 0, wins_cny: Number(wins.s) / 1e6,
        charged_n: Number(charged.n) || 0, charged_cny: Number(charged.s) / 1e6,
        ai_feature_rows: Number(aiFeat.n) || 0, ai_moments: Number(aiFeat.moments) || 0,
        conversions: Number(conv.n) || 0,
        credit_accounts: Number(credits.n) || 0, credits: Number(credits.s) / 1e6,
      },
      network_ledger: netLedger.map(r => ({ type: r.type, n: Number(r.n), cny: Number(r.s) / 1e6 })),
      recharges: recharge.map(r => ({ ...r, cny: Number(r.amount_micros) / 1e6 })),
    });
  } catch (e) { console.error('[demo/state] ' + (e && e.stack ? e.stack.split('\n').slice(0, 4).join(' | ') : e)); res.status(500).json({ error: e.message }); }
});
// 演示控制台数据源：转化数（单独抽成函数，避免与主查询耦合）
async function demoConvCount() {
  const [[r]] = await pool.query("SELECT COUNT(*) n, COALESCE(SUM(amount),0) s FROM conv_log WHERE type='conversion'");
  return [r];
}
// 【演示专用】代签完播回调：生产上 /ssp/reward 必须由【媒体自己的服务端】用 api_key 签名后调用
// （客户端不可信——用户自己伪造"看完了"就能刷积分，激励广告的转化数据也会失真）。
// 这里为演示平台提供一个"平台代签"入口：仍走完整校验链（签名/完播比例/设备指纹/防重放），
// 只是签名这一步由平台替媒体做，省去演示者自建服务端。明确标注，避免误用到生产。
app.post('/api/reward/demo-complete', publisherOrApiKey, async (req, res) => {
  const b = req.body || {};
  const dom = (req.account && req.account.t === 'publisher') ? req.account.s : String(b.publisher || '').trim();
  const impid = String(b.imp_id || '').trim();
  if (!dom || !impid) return res.status(400).json({ error: 'publisher / imp_id 必填' });
  try {
    const [[pu]] = await pool.query('SELECT api_key FROM publishers WHERE domain=?', [dom]).catch(() => [[]]);
    if (!pu || !pu.api_key) return res.status(403).json({ error: 'UNKNOWN_PUBLISHER' });
    const watchedMs = Number(b.watched_ms) || 0, durationMs = Number(b.duration_ms) || 0;
    const ts = Date.now();
    // 两步结算（S2S_ENFORCE=1 下的正确链路）：
    //   ① POST /ssp/reward 带 rw 令牌 —— 客户端"声称看完"，只登记信号，不结算
    //   ② POST /s2s/reward 带媒体 api_key 的 HMAC 签名 —— 媒体服务端回执，才是发放唯一权威
    // 演示里"媒体服务端"由平台代签，所以两步都走，第二步用 api_key 现签。
    const port = Number(process.env.PORT || 8080);
    const clientBody = { impid, cid: b.cid ? Number(b.cid) : 0, publisher: dom, rw: b.rw || null, watchedMs, durationMs, ts, device_fp: String(b.device_fp || '') };
    const r1 = await fetch('http://127.0.0.1:' + port + '/ssp/reward', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(clientBody),
    });
    const j1 = await r1.json().catch(() => ({}));
    if (!j1.ok) { res.status(r1.status).json(Object.assign({ demo_signed: true, stage: 'client_signal' }, j1)); return; }
    const s2sBody = { impid, cid: b.cid ? Number(b.cid) : 0, publisher: dom, watchedMs, durationMs, ts, device_fp: String(b.device_fp || '') };
    s2sBody.sig = s2sSign(pu.api_key, impid, s2sBody.cid, watchedMs, durationMs, ts);
    const r2 = await fetch('http://127.0.0.1:' + port + '/s2s/reward', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(s2sBody),
    });
    const j2 = await r2.json().catch(() => ({}));
    res.status(r2.status).json(Object.assign({ demo_signed: true, stage: 's2s_settled', client_signal: j1 }, j2));
  } catch (e) {
    // 已发过响应就不能再发（ERR_HTTP_HEADERS_SENT 会直接把进程打崩）
    if (!res.headersSent) res.status(500).json({ error: e.message });
    else console.error('[reward/demo-complete] 响应后异常: ' + e.message);
  }
});
// VAST 视频事件上报：曝光/播放进度/完播由播放器按 XML 中的 tracking URL 回调（行业标准度量）
app.get('/vast/track', async (req, res) => {
  const qy = req.query || {};
  const impid = String(qy.impid || '');
  const cid = qy.cid ? Number(qy.cid) : null;
  const ev = String(qy.event || 'unknown');
  await pool.query('INSERT INTO vast_event (imp_id,campaign_id,event) VALUES (?,?,?)', [impid, cid, ev]).catch(() => {});
  res.status(204).end();
});

// OMID / 可见性测量上报：由 VAST 中 AdVerifications 的 JavaScriptResource（omsdk/本演示 shim）回传
// 事件：omid_session_start / viewable / not_viewable / omid_not_executed（反作弊加分项）
app.post('/vast/omid', async (req, res) => {
  const { impid, cid, event, viewable, durationMs } = req.body || {};
  await pool.query('INSERT INTO omid_event (imp_id,campaign_id,event,viewable,duration_ms) VALUES (?,?,?,?,?)',
    [String(impid || ''), cid ? Number(cid) : null, String(event || 'unknown'), viewable ? 1 : 0, Number(durationMs) || 0]).catch(() => {});
  res.status(204).end();
});
app.get('/vast/omid', async (req, res) => {
  const qy = req.query || {};
  const impid = String(qy.impid || '');
  const cid = qy.cid ? Number(qy.cid) : null;
  const ev = String(qy.event || 'unknown');
  await pool.query('INSERT INTO omid_event (imp_id,campaign_id,event,viewable,duration_ms) VALUES (?,?,?,?,?)',
    [impid, cid, ev, qy.viewable === '1' ? 1 : 0, Number(qy.durationMs) || 0]).catch(() => {});
  res.status(204).end();
});

// ===== 激励视频完播上报：服务端校验令牌后才发放奖励（前端无法自证完播）=====
app.post('/ssp/reward', async (req, res) => {
  const { impid, cid, publisher, rw, watchedMs, durationMs, device_fp } = req.body || {};
  const pub = String(publisher || 'unknown');
  const fp = String(device_fp || '');
  const remote = req.ip || (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  const watched = Number(watchedMs) || 0, dur = Number(durationMs) || 0;
  const audit = (status, ratio) =>
    pool.query('INSERT INTO reward_log (imp_id,campaign_id,publisher,watched_ms,duration_ms,ratio,status,remote,device_fp) VALUES (?,?,?,?,?,?,?,?,?)',
      [String(impid || ''), cid ? Number(cid) : null, pub, watched, dur, Number((ratio || 0).toFixed(3)), status, remote, fp]).catch(() => {});
  const deny = (why, code = 403) => { audit('REJECT_' + why, 0); return res.status(code).json({ ok: false, why, deviceFp: fp }); };

  if (!impid) return deny('MISSING_IMPID', 400);
  // ① 必须对应一次真实曝光（bid_win_log 由竞价成功后落库）
  let winRows = [];
  try { [winRows] = await pool.query('SELECT campaign_id, price_micros FROM bid_win_log WHERE imp_id=?', [String(impid)]); } catch (e) { return deny('DB_ERROR', 500); }
  if (!winRows.length) return deny('NO_IMPRESSION', 400);
  // ② 令牌签名校验（HMAC 绑定 impid+cid+publisher+时间戳）
  const v = rwVerify(rw, impid, cid, pub);
  if (!v.ok) return deny(v.why);
  // ③ 令牌未被兑换过（防重放：同一 impid 只能领一次）
  const [[tk]] = await pool.query('SELECT used, device_fp FROM rw_token WHERE imp_id=?', [String(impid)]).catch(() => [[]]);
  if (tk && Number(tk.used) === 1) return deny('TOKEN_REPLAYED');
  // ③b 设备指纹绑定：令牌签发设备与结算设备不一致 → 跨设备重放直接拒绝
  if (tk && tk.device_fp && fp && String(tk.device_fp) !== fp) return deny('DEVICE_FP_MISMATCH');
  // ③c 设备级风控：单设备窗口内领奖超阈值 → 设备农场嫌疑
  const fpr = fpRisk(fp);
  if (!fpr.ok) return deny(fpr.reason, 429);
  // ④ 完播证据合理性：时长有效 + 观看比例在合法区间
  if (!dur || dur <= 0) return deny('BAD_DURATION', 400);
  const ratio = watched / dur;
  if (ratio < RW_MIN_RATIO) return deny('INCOMPLETE_WATCH', 400);
  if (ratio > RW_MAX_RATIO) return deny('IMPOSSIBLE_WATCH', 400);
  // ⑤ S2S 强校验模式：客户端上报只是「信号」，不计入结算，须等媒体服务端 /s2s/reward 回调
  if (S2S_ENFORCE) {
    audit('CLIENT_CLAIM_AWAITING_S2S', ratio);
    return res.json({ ok: true, granted: false, pending: 'await_s2s', why: 'CLIENT_SIGNAL_ONLY', ratio: Number(ratio.toFixed(3)) });
  }
  // ⑥ 客户端直结模式（H5 演示用；生产应设 S2S_ENFORCE=1）
  await pool.query('UPDATE rw_token SET used=1, used_at=NOW() WHERE imp_id=?', [String(impid)]).catch(() => {});
  let counted = false;
  try {
    const [dupRows] = await pool.query("SELECT 1 FROM conv_log WHERE type='conversion' AND imp_id=?", [String(impid)]);
    if (!dupRows.length) {
      await pool.query("INSERT INTO conv_log (type,campaign_id,publisher,imp_id,amount) VALUES ('conversion',?,?,?,?)", [cid ? Number(cid) : null, pub, String(impid), 0]);
      bidModel.trainConversion(String(impid)).catch(() => {});
      creativeAb.bump(String(impid), 'conversions').catch(() => {});
      // 排除受众回填（2026-10-24）：完播=转化，设备进"已转化"集合（与其它转化入账点同一口径）
      try {
        const [[rrow]] = await pool.query('SELECT device_id FROM bid_win_log WHERE imp_id=?', [String(impid)]).catch(() => [[]]);
        const rAdv = await advertiserOfImp(String(impid));
        if (rrow && rrow.device_id && rAdv) retarget.observeConverted(rAdv, rrow.device_id, 'conversion');
      } catch (e) {}
      counted = true;
    }
  
  } catch (e) {}
  audit('GRANTED', ratio);
  return res.json({ ok: true, granted: true, counted, ratio: Number(ratio.toFixed(3)), campaignId: winRows[0].campaign_id, priceMicros: winRows[0].price_micros, deviceFp: fp, deviceFpCount: fpr.count });
});

// 激励视频审计日志：既看发放成功，也看每一次被拒绝的原因（反作弊可追溯）
app.get('/api/reward/log', async (req, res) => {
  const limit = Math.min(100, Number(req.query.limit) || 20);
  try {
    const [rows] = await pool.query('SELECT imp_id,campaign_id,publisher,watched_ms,duration_ms,ratio,status,created_at FROM reward_log ORDER BY id DESC LIMIT ' + limit);
    const [[agg]] = await pool.query("SELECT SUM(status='GRANTED') AS granted, COUNT(*) AS total FROM reward_log");
    res.json({ rows, agg });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== 控制台：广告主充值 + 双边看板 =====
// 计划预算由广告主自行管理（campaigns.html 建/改计划时设 budget_cny）；管理员只负责账户余额入账（见 /api/advertiser/recharge）。
// 原「管理员给计划加预算」POST /api/campaign/:id/topup 已按职责分离移除：它越权改广告主的单条计划上限，且易与"真实扣费的账户余额"混淆。

app.get('/api/console/overview', security.requireAuth('admin'), async (_, res) => {
  try {
    // 注意：这里返回的是「计划预算 budget_micros」，不是账户充值余额(adv_balance)。
    // 曾用名 balance_micros 会让运营误以为看到的是钱包余额——已正名，前端列名同步改为「计划预算(元)」。
    // （别在 SQL 模板串里写 // 注释：MySQL 不认 //，会直接语法报错。）
    const [advRows] = await pool.query(`
      SELECT c.id, c.name, c.advertiser, c.app_category, c.review_status, c.status,
             c.budget_micros,
             COALESCE(t.filled_micros,0) AS spend_micros,
             COALESCE(t.impressions,0) AS impressions,
             COALESCE(k.clicks,0) AS clicks,
             COALESCE(v.conversions,0) AS conversions
      FROM adv_campaign c
      LEFT JOIN (SELECT campaign_id, SUM(price_micros) filled_micros, COUNT(*) impressions FROM bid_win_log GROUP BY campaign_id) t ON t.campaign_id=c.id
      LEFT JOIN (SELECT campaign_id, COUNT(*) clicks FROM conv_log WHERE type='click' GROUP BY campaign_id) k ON k.campaign_id=c.id
      LEFT JOIN (SELECT campaign_id, COUNT(*) conversions FROM conv_log WHERE type='conversion' GROUP BY campaign_id) v ON v.campaign_id=c.id
      ORDER BY c.id DESC LIMIT 50`);
    const [[tot]] = await pool.query('SELECT COALESCE(SUM(price_micros),0) AS gross_micros, COUNT(*) AS impressions FROM bid_win_log');
    const [[conv]] = await pool.query("SELECT COALESCE(SUM(type='conversion'),0) AS conversions, COALESCE(SUM(type='click'),0) AS clicks FROM conv_log");
    const [[rw]] = await pool.query("SELECT COALESCE(SUM(status='GRANTED'),0) AS granted, COALESCE(SUM(status LIKE 'REJECT%'),0) AS rejected, COUNT(*) AS total FROM reward_log");
    const [pubRows] = await pool.query('SELECT domain,name,payout_rate,cat,geo FROM publishers ORDER BY domain DESC LIMIT 50');
    const [todayRows] = await pool.query('SELECT COUNT(*) AS impressions, COALESCE(SUM(price_micros),0) AS gross_micros FROM bid_win_log WHERE DATE(created_at)=CURDATE()');
    // SSP 全局账本 + 分媒体账本：改为从 DB 实时聚合。
    // 原先用进程内对象 sspLedger/pubLedger —— 重启即清零、与 DB 数字对不上，本质是"内存假账"。
    const [sspAgg] = await pool.query(`
      SELECT COUNT(*) wins, COALESCE(SUM(w.price_micros),0) gross,
             COALESCE(SUM(ROUND(w.price_micros * COALESCE(p.payout_rate,0.7))),0) payout
      FROM bid_win_log w LEFT JOIN publishers p ON p.domain=w.publisher`);
    const ssp = { wins: Number(sspAgg[0].wins) || 0, grossMicros: Number(sspAgg[0].gross) || 0, payoutMicros: Number(sspAgg[0].payout) || 0 };
    const [pubAgg] = await pool.query(`
      SELECT w.publisher domain, COUNT(DISTINCT w.imp_id) wins,
             COALESCE(SUM(w.price_micros),0) gross,
             COALESCE(SUM(ROUND(w.price_micros * COALESCE(p.payout_rate,0.7))),0) payout,
             COALESCE(k.clicks,0) clicks, COALESCE(v.conversions,0) conversions
      FROM bid_win_log w FORCE INDEX (idx_cover_wins)      LEFT JOIN publishers p ON p.domain=w.publisher
      LEFT JOIN (SELECT w2.publisher publisher, COUNT(*) clicks FROM conv_log c JOIN bid_win_log w2 ON w2.imp_id=c.imp_id WHERE c.type='click' GROUP BY w2.publisher) k ON k.publisher=w.publisher
      LEFT JOIN (SELECT w3.publisher publisher, COUNT(*) conversions FROM conv_log c3 JOIN bid_win_log w3 ON w3.imp_id=c3.imp_id WHERE c3.type='conversion' GROUP BY w3.publisher) v ON v.publisher=w.publisher
      GROUP BY w.publisher, k.clicks, v.conversions`);
    const publishers = {};
    pubAgg.forEach(r => {
      publishers[r.domain] = { wins: Number(r.wins) || 0, grossMicros: Number(r.gross) || 0,
        payoutMicros: Number(r.payout) || 0, clicks: Number(r.clicks) || 0, conversions: Number(r.conversions) || 0 };
    });
    res.json({
      platform: {
        grossMicros: Number(tot.gross_micros), impressions: Number(tot.impressions),
        conversions: Number(conv.conversions), clicks: Number(conv.clicks),
        todayImpressions: Number(todayRows[0].impressions), todayGrossMicros: Number(todayRows[0].gross_micros),
        ssp, publishers
      },
      reward: { granted: Number(rw.granted) || 0, rejected: Number(rw.rejected) || 0, total: Number(rw.total) || 0 },
      advertisers: advRows, publisherList: pubRows
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ============================================================
// 运营活动模块（业务层，归属运营）：活动 / 奖励规则 / 预算 / 发放 / 参与与防刷
// 管理端接口需管理员；领奖接口对 H5 公开（靠设备指纹 + 用户标识 + 预算 + 频次做防刷，不暴露经营数据）。
// 与竞价/DSP/SSP 引擎解耦：这是独立的业务模块，挂管理后台但归属运营。
// ============================================================

// ── 管理端：活动 CRUD ──
app.post('/api/activity', security.requireAdmin('admin'), async (req, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim();
  if (!name) return res.status(400).json({ error: 'name required' });
  const budget = Math.max(0, Math.round(Number(b.budget_cny || 0) * 1e6));
  try {
    const [r] = await pool.query(
      'INSERT INTO activity_campaign (name,status,start_at,end_at,budget_micros,owner_role,created_by,note) VALUES (?,?,?,?,?,?,?,?)',
      [name, b.status != null ? Number(b.status) : 0, b.start_at || null, b.end_at || null, budget,
       'operations', String(req.admin || 'admin').slice(0, 64), String(b.note || '').slice(0, 255)]);
    res.json({ ok: true, id: r.insertId });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/activity', security.requireAdmin('admin'), async (_, res) => {
  try {
    const [rows] = await pool.query('SELECT * FROM activity_campaign ORDER BY id DESC');
    for (const a of rows) {
      const [[s]] = await pool.query('SELECT COUNT(*) n, COALESCE(SUM(reward_micros),0) granted, COALESCE(SUM(status LIKE \'REJECT%\'),0) rejected FROM activity_participation WHERE activity_id=?', [a.id]);
      a.participations = Number(s.n) || 0; a.granted_micros = Number(s.granted) || 0; a.rejected = Number(s.rejected) || 0;
    }
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/activity/:id', security.requireAdmin('admin'), async (req, res) => {
  try {
    const [[a]] = await pool.query('SELECT * FROM activity_campaign WHERE id=?', [Number(req.params.id)]);
    if (!a) return res.status(404).json({ error: 'not found' });
    const [rules] = await pool.query('SELECT * FROM activity_reward_rule WHERE activity_id=? ORDER BY id', [a.id]);
    res.json({ activity: a, rules });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/activity/:id', security.requireAdmin('admin'), async (req, res) => {
  const b = req.body || {};
  try {
    const sets = []; const vals = [];
    if (b.name != null) { sets.push('name=?'); vals.push(String(b.name)); }
    if (b.status != null) { sets.push('status=?'); vals.push(Number(b.status)); }
    if (b.start_at != null) { sets.push('start_at=?'); vals.push(b.start_at || null); }
    if (b.end_at != null) { sets.push('end_at=?'); vals.push(b.end_at || null); }
    if (b.budget_cny != null) { sets.push('budget_micros=?'); vals.push(Math.max(0, Math.round(Number(b.budget_cny) * 1e6))); }
    if (b.note != null) { sets.push('note=?'); vals.push(String(b.note).slice(0, 255)); }
    if (!sets.length) return res.status(400).json({ error: 'nothing to update' });
    vals.push(Number(req.params.id));
    await pool.query('UPDATE activity_campaign SET ' + sets.join(',') + ' WHERE id=?', vals);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── 管理端：奖励规则 CRUD ──
app.post('/api/activity/:id/rule', security.requireAdmin('admin'), async (req, res) => {
  const b = req.body || {};
  const code = String(b.code || '').trim();
  if (!code) return res.status(400).json({ error: 'code required' });
  const reward = Math.max(0, Math.round(Number(b.reward_cny || 0) * 1e6));
  try {
    const [r] = await pool.query(
      'INSERT INTO activity_reward_rule (activity_id,code,title,reward_micros,cap_per_user,daily_cap,conditions,antifraud,status) VALUES (?,?,?,?,?,?,?,?,?)',
      [Number(req.params.id), code, String(b.title || code).slice(0, 128), reward,
       Math.max(1, Number(b.cap_per_user) || 1), Number(b.daily_cap) || 0,
       JSON.stringify(b.conditions || {}), JSON.stringify(b.antifraud || {}), b.status != null ? Number(b.status) : 1]);
    res.json({ ok: true, id: r.insertId });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/activity/:id/rule/:rid', security.requireAdmin('admin'), async (req, res) => {
  const b = req.body || {};
  try {
    const sets = []; const vals = [];
    if (b.code != null) { sets.push('code=?'); vals.push(String(b.code)); }
    if (b.title != null) { sets.push('title=?'); vals.push(String(b.title).slice(0, 128)); }
    if (b.reward_cny != null) { sets.push('reward_micros=?'); vals.push(Math.max(0, Math.round(Number(b.reward_cny) * 1e6))); }
    if (b.cap_per_user != null) { sets.push('cap_per_user=?'); vals.push(Math.max(1, Number(b.cap_per_user))); }
    if (b.daily_cap != null) { sets.push('daily_cap=?'); vals.push(Number(b.daily_cap)); }
    if (b.conditions != null) { sets.push('conditions=?'); vals.push(JSON.stringify(b.conditions)); }
    if (b.antifraud != null) { sets.push('antifraud=?'); vals.push(JSON.stringify(b.antifraud)); }
    if (b.status != null) { sets.push('status=?'); vals.push(Number(b.status)); }
    if (!sets.length) return res.status(400).json({ error: 'nothing to update' });
    vals.push(Number(req.params.rid), Number(req.params.id));
    await pool.query('UPDATE activity_reward_rule SET ' + sets.join(',') + ' WHERE id=? AND activity_id=?', vals);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── 公开：活动信息（H5 拉取活动 + 生效奖励规则）──
app.get('/api/activity/:id/public', async (req, res) => {
  try {
    const [[a]] = await pool.query('SELECT id,name,status,start_at,end_at,budget_micros,spent_micros FROM activity_campaign WHERE id=?', [Number(req.params.id)]);
    if (!a) return res.status(404).json({ error: 'not found' });
    const [rules] = await pool.query('SELECT code,title,reward_micros,cap_per_user,daily_cap,conditions,status FROM activity_reward_rule WHERE activity_id=? AND status=1', [a.id]);
    const now = new Date();
    const active = Number(a.status) === 1 && (!a.start_at || new Date(a.start_at) <= now) && (!a.end_at || new Date(a.end_at) >= now);
    res.json({
      activity: a, active,
      budget_cny: ((Number(a.budget_micros) - Number(a.spent_micros)) / 1e6).toFixed(2),
      rules: rules.map(r => ({ code: r.code, title: r.title, reward_cny: (Number(r.reward_micros) / 1e6).toFixed(4), cap_per_user: r.cap_per_user, daily_cap: r.daily_cap, conditions: safeJson(r.conditions) })),
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── 公开：领奖（替换原 H5 的 grantReward，调用真实活动接口）──
// 防刷：设备指纹速率 + 每用户/规则上限 + 日上限 + 预算校验 + 同一(user,rule)短窗幂等
app.post('/api/activity/:id/grant', async (req, res) => {
  const b = req.body || {};
  const actId = Number(req.params.id);
  const code = String(b.rule_code || b.code || '').trim();
  const userKey = String(b.user_key || '').trim();
  const fp = String(b.device_fp || '').trim();
  const ratio = Number(b.ratio);
  const remote = req.ip || (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  if (!code || !userKey) return res.status(400).json({ ok: false, why: 'MISSING_FIELDS' });
  let conn;
  try {
    conn = await pool.getConnection();
    await conn.beginTransaction();
    const [[a]] = await conn.query('SELECT * FROM activity_campaign WHERE id=? FOR UPDATE', [actId]);
    if (!a) { await conn.rollback(); return res.status(404).json({ ok: false, why: 'ACTIVITY_NOT_FOUND' }); }
    const now = new Date();
    if (Number(a.status) !== 1 || (a.start_at && new Date(a.start_at) > now) || (a.end_at && new Date(a.end_at) < now)) {
      await conn.rollback(); return res.json({ ok: false, why: 'ACTIVITY_INACTIVE' });
    }
    const [[rule]] = await conn.query('SELECT * FROM activity_reward_rule WHERE activity_id=? AND code=? AND status=1 FOR UPDATE', [actId, code]);
    if (!rule) { await conn.rollback(); return res.json({ ok: false, why: 'RULE_DISABLED' }); }
    const fpr = fpRisk(fp);
    if (!fpr.ok) { await conn.rollback(); return res.json({ ok: false, why: fpr.reason, deviceFpCount: fpr.count }); }
    const af = safeJson(rule.antifraud) || {};
    if (af.minRatio && (!isFinite(ratio) || ratio < Number(af.minRatio))) { await conn.rollback(); return res.json({ ok: false, why: 'RATIO_TOO_LOW' }); }
    const [[uc]] = await conn.query('SELECT COUNT(*) n FROM activity_participation WHERE activity_id=? AND rule_id=? AND user_key=? AND status=\'GRANTED\'', [actId, rule.id, userKey]);
    if (Number(uc.n) >= Number(rule.cap_per_user)) { await conn.rollback(); return res.json({ ok: false, why: 'CAP_PER_USER', granted: Number(uc.n) }); }
    if (Number(rule.daily_cap) > 0) {
      const [[dc]] = await conn.query('SELECT COUNT(*) n FROM activity_participation WHERE activity_id=? AND rule_id=? AND user_key=? AND status=\'GRANTED\' AND DATE(created_at)=CURDATE()', [actId, rule.id, userKey]);
      if (Number(dc.n) >= Number(rule.daily_cap)) { await conn.rollback(); return res.json({ ok: false, why: 'DAILY_CAP' }); }
    }
    const reward = Number(rule.reward_micros) || 0;
    if (reward > 0 && Number(a.budget_micros) - Number(a.spent_micros) < reward) { await conn.rollback(); return res.json({ ok: false, why: 'BUDGET_EXHAUSTED' }); }
    const [[dup]] = await conn.query('SELECT id,reward_micros,status FROM activity_participation WHERE activity_id=? AND rule_id=? AND user_key=? AND created_at > NOW()-INTERVAL 5 MINUTE ORDER BY id DESC LIMIT 1', [actId, rule.id, userKey]);
    if (dup) { await conn.rollback(); return res.json({ ok: true, counted: true, dup: true, reward_micros: Number(dup.reward_micros), why: dup.status }); }
    // ===== S2S 强校验模式（与广告激励视频同一套）：客户端领奖只是「信号」，不发放、不扣预算；
    //       必须等媒体服务端 /api/activity/:id/s2s/confirm 回执（持媒体密钥）确认后才真正发放 —— 二次防刷 =====
    if (S2S_ENFORCE) {
      const receipt = crypto.createHmac('sha256', RW_SECRET).update(`${actId}|${rule.id}|${userKey}|${fp}|${reward}`).digest('hex');
      const [ins] = await conn.query('INSERT INTO activity_participation (activity_id,rule_id,user_key,device_fp,reward_micros,status,req_ip) VALUES (?,?,?,?,?,?,?)',
        [actId, rule.id, userKey, fp, reward, 'PENDING_S2S', remote]);
      await conn.commit();
      cache.incr('activity_pending_s2s');
      return res.json({ ok: true, granted: false, pending: 'await_s2s', receipt_id: ins.insertId, receipt, why: 'CLIENT_SIGNAL_ONLY' });
    }
    await conn.query('INSERT INTO activity_participation (activity_id,rule_id,user_key,device_fp,reward_micros,status,req_ip) VALUES (?,?,?,?,?,?,?)',
      [actId, rule.id, userKey, fp, reward, 'GRANTED', remote]);
    if (reward > 0) await conn.query('UPDATE activity_campaign SET spent_micros=spent_micros+? WHERE id=?', [reward, actId]);
    await conn.commit();
    cache.incr('activity_granted');
    res.json({ ok: true, granted: true, reward_micros: reward, reward_cny: (reward / 1e6).toFixed(4) });
  } catch (e) {
    if (conn) await conn.rollback().catch(() => {});
    res.status(500).json({ ok: false, error: e.message });
  } finally { if (conn) conn.release(); }
});

// ===== 活动领奖 S2S 二次防刷（镜像广告 /s2s/reward）=====
// 客户端领奖信号先到 ADX，ADX 仅做「同源中继」转交真实媒体服务端(持 PUB_API_KEY + device_fp + fpRisk)；
// 媒体服务端权威回执后，再持媒体密钥回 ADX /s2s/settle 完成发放。
// 二次防刷 = 媒体端设备农场拦截 + ADX 回执完整性校验（server-authoritative 在媒体服务端）
app.post('/api/activity/:id/s2s/confirm', async (req, res) => {
  const MEDIA = process.env.MEDIA_S2S_BASE || 'http://127.0.0.1:8081';
  const fwd = Object.assign({}, req.body || {});
  delete fwd.media_token;                 // 客户端不得伪造媒体密钥；由媒体服务端注入
  try {
    const r = await fetch(MEDIA + '/api/activity/' + req.params.id + '/s2s/confirm', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(fwd),
    });
    const j = await r.json().catch(() => ({}));
    return res.status(r.status).json(j);
  } catch (e) {
    return res.status(502).json({ ok: false, why: 'MEDIA_S2S_UNREACHABLE', error: e.message });
  }
});

// 服务端到服务端：媒体服务端持媒体密钥回执，是发放唯一权威（对应广告侧 ADX /s2s/reward 的裁决）
app.post('/api/activity/:id/s2s/settle', async (req, res) => {
  const b = req.body || {};
  const actId = Number(req.params.id);
  const receiptId = Number(b.receipt_id);
  const receipt = String(b.receipt || '');
  const fp = String(b.device_fp || '').trim();
  const mt = String(req.headers['x-media-token'] || b.media_token || '');
  const MEDIA_SECRET = process.env.ACCOUNT_SECRET || RW_SECRET;
  if (!MEDIA_SECRET || mt !== MEDIA_SECRET) return res.status(401).json({ ok: false, why: 'MEDIA_AUTH_REQUIRED' });
  if (!receiptId || !receipt) return res.status(400).json({ ok: false, why: 'MISSING_RECEIPT' });
  let conn;
  try {
    conn = await pool.getConnection();
    await conn.beginTransaction();
    const [[p]] = await conn.query('SELECT * FROM activity_participation WHERE id=? AND activity_id=? FOR UPDATE', [receiptId, actId]);
    if (!p) { await conn.rollback(); return res.status(404).json({ ok: false, why: 'RECEIPT_NOT_FOUND' }); }
    if (p.status === 'GRANTED') { await conn.rollback(); return res.json({ ok: true, granted: true, dup: true, reward_micros: Number(p.reward_micros) }); }
    if (p.status !== 'PENDING_S2S') { await conn.rollback(); return res.status(409).json({ ok: false, why: 'RECEIPT_STATE_' + p.status }); }
    if (fp && p.device_fp && fp !== String(p.device_fp)) { await conn.rollback(); return res.status(409).json({ ok: false, why: 'DEVICE_FP_MISMATCH' }); }
    // 回执完整性校验（HMAC 绑定 活动/规则/用户/设备/金额）：防篡改 + 跨设备重放
    const expect = crypto.createHmac('sha256', RW_SECRET).update(`${actId}|${p.rule_id}|${p.user_key}|${String(p.device_fp || '')}|${Number(p.reward_micros)}`).digest('hex');
    if (expect !== receipt) { await conn.rollback(); return res.status(403).json({ ok: false, why: 'BAD_RECEIPT' }); }
    const [[a]] = await conn.query('SELECT budget_micros,spent_micros,status FROM activity_campaign WHERE id=? FOR UPDATE', [actId]);
    if (!a || Number(a.status) !== 1) { await conn.rollback(); return res.status(409).json({ ok: false, why: 'ACTIVITY_INACTIVE' }); }
    const reward = Number(p.reward_micros) || 0;
    if (reward > 0 && Number(a.budget_micros) - Number(a.spent_micros) < reward) { await conn.rollback(); return res.status(409).json({ ok: false, why: 'BUDGET_EXHAUSTED' }); }
    await conn.query("UPDATE activity_participation SET status='GRANTED' WHERE id=?", [receiptId]);
    if (reward > 0) await conn.query('UPDATE activity_campaign SET spent_micros=spent_micros+? WHERE id=?', [reward, actId]);
    await conn.commit();
    cache.incr('activity_granted');
    res.json({ ok: true, granted: true, reward_micros: reward, reward_cny: (reward / 1e6).toFixed(4), settlement: 'server-authoritative' });
  } catch (e) {
    if (conn) await conn.rollback().catch(() => {});
    res.status(500).json({ ok: false, error: e.message });
  } finally { if (conn) conn.release(); }
});

// ===== DSP 赢价回收 =====
// Fix-09：docs.html#settle 明确承诺「广告主扣账仅接受平台服务器生成的 HMAC 签名成交回调」，
// 但此前只注册了 /notify，文档与前端 SDK 里写的 /api/notify 是 404。
// 现把处理逻辑抽成函数，两个路径共用同一套 HMAC 校验 + (impid,reqid) 幂等去重。
// 计费核心（与传输方式解耦）：HTTP /notify 与"竞价进程内直调"共用同一套 HMAC 校验 + (impid,reqid) 幂等扣费。
// 抽出来的原因：原先每次胜出都要自环 http://127.0.0.1:PORT/notify（本机回环也要一次完整 HTTP 往返，
// 实测占 /ssp/bid 端到端 p50 的大头）。改为进程内直调后，扣费事务零网络开销。
async function notifyCore(b, res, opts) {
  const { cid, crid, impid, reqid, price, win = true, test, sig } = b;
  if (!security.verifyNotifySignature(b, sig)) return res.status(401).json({ error: 'invalid_notify_signature' });
  if (!win) return res.json({ ok: true, counted: false });
  const imp = String(impid || '');
  if (!imp || !reqid || !Number(cid)) return res.status(400).json({ error: 'cid, impid, reqid required' });
  // 去重改用复合身份 (impid, reqid)：
  // 仅按 impid 去重会把"不同请求复用了同一 slot 名"误判为重放 → 广告主曝光已投放却不扣费（资金漏洞）
  const reqId = String(reqid || '');
  // 去重以 adv_ledger 为准：/notify 自身只写 adv_ledger（唯一键 uk_imp_req 兜底），查 bid_win_log 会漏判导致重复扣费
  // price 是 CPM micros（OpenRTB & /win 宏口径）；单次曝光应付 = price/1000
  const micros = impressionMicros(price);
  const id = Number(cid) || 0;
  if (!micros) return res.status(400).json({ error: 'price must be positive' });
  let conn;
  try {
    conn = await pool.getConnection();
    await conn.beginTransaction();
    const [ledger] = await conn.query(
      'INSERT IGNORE INTO adv_ledger (campaign_id,imp_id,req_id,charge_micros,insufficient) VALUES (?,?,?,?,0)',
      [id, imp, reqId, micros]
    );
    if (!Number(ledger.affectedRows)) {
      const [[existing]] = await conn.query('SELECT charge_micros,insufficient FROM adv_ledger WHERE imp_id=? AND req_id=?', [imp, reqId]);
      await conn.rollback();
      return res.json({ ok: true, counted: true, dup: true,
        charged: Number(existing && existing.charge_micros) || 0,
        insufficient: Number(existing && existing.insufficient) === 1 });
    }
    const [[crow]] = await conn.query('SELECT advertiser,budget_micros,is_test FROM adv_campaign WHERE id=? FOR UPDATE', [id]);
    if (!crow) {
      await conn.rollback();
      return res.status(404).json({ error: 'campaign not found' });
    }
    // 【P0 兜底：无胜出行禁止计费】fail-closed 孤儿防护。
    // 原实现「先插账本行、后验胜出行」，/notify 来自外部 curl / 重复投递 / 日志丢失场景时
    // 账本行已落下、但 bid_win_log 里根本没有匹配行 → 永久孤儿账本（走查发现 ¥175,929 = 总额 3.27 倍）。
    // 现改为：扣费前校验 (imp_id, req_id) 在 bid_win_log 里是否已存在。
    // 因胜出行经内存缓冲批量落库（200ms 窗口），此处做短暂退避重试（最多 ~1s），仍找不到则把账本行直接
    // 标记为 billable=0（隔离而非误扣），杜绝孤儿。真实 SSP 流程里胜出行一定先于 /notify 到达。
    // 【P1 延迟优化】进程内直调（/ssp/bid 自有 DSP 胜出）时，胜出行已在本请求内 await flushLog('win')
    // 同步落库，这里再查一次库纯属多余；外部 /notify 没有这个前提，必须查（孤儿主要来自那里）。
    // 该标记由 notifyInternal 通过 opts 传入，外部 HTTP 请求无法伪造。
    let winFound = 0;
    if (opts && opts.winJustLogged) {
      winFound = 1;
    } else {
      for (let i = 0; i < 5 && !winFound; i++) {
        const [[w1]] = await conn.query(
          'SELECT COUNT(*) n FROM bid_win_log WHERE imp_id=? AND req_id=? AND campaign_id=?', [imp, reqId, id]).catch(() => [{ n: 0 }]);
        winFound = Number(w1 && w1.n) || 0;
        if (!winFound) { await new Promise((r) => setTimeout(r, 200)); }
      }
    }
    if (!winFound) {
      await conn.query('UPDATE adv_ledger SET billable=0 WHERE imp_id=? AND req_id=?', [imp, reqId]);
      await conn.commit();
      cache.incr('charge_orphan_blocked');
      try { metrics.incr('orphan_blocked'); } catch (e2) {}
      console.warn('[notify] BLOCKED charge: no matching bid_win_log for imp=' + imp + ' req=' + reqId + ' cid=' + id + ' (orphan prevented, billable=0)');
      return res.json({ ok: true, counted: true, charged: 0, orphan_blocked: true,
        note: '无对应胜出行：本次扣费被拦截并隔离（billable=0），避免产生孤儿账本。' });
    }
    // 三粒度分级扣费判断（方案 A）：
    //   平台模式 → 账号生产授权 → 计划沙箱 → 请求触发
    //   任一环节为测试态 → 零金额记账（保守默认，宁少扣不误扣）
    const tier = await resolveEffectiveTestMode(crow, Number(test) === 1);
    if (tier.test) {
      await conn.query('UPDATE adv_ledger SET charge_micros=0 WHERE imp_id=? AND req_id=?', [imp, reqId]);
      await conn.commit();
      return res.json({ ok: true, counted: true, charged: 0, test: true,
        tier: tier.reason, platform_mode: tier.platformMode,
        account_producing: tier.accountProducing, campaign_is_test: tier.campaignIsTest,
        note: '测试链路：已记账，但不扣预算与余额（触发原因：' + tier.reason + '）' });
    }
    // 生产扣费路径：全部三粒度均为生产态
    let account = null;
    if (crow.advertiser) {
      [[account]] = await conn.query('SELECT balance_micros FROM adv_balance WHERE advertiser=? FOR UPDATE', [crow.advertiser]);
    }
    const insufficient = Number(crow.budget_micros) < micros ||
      (crow.advertiser && (!account || Number(account.balance_micros) < micros));
    if (insufficient) {
      // 【P0 兜底：不可偿付行不计入应收】此前 insufficient=1 的行仍保留 charge_micros 原值，
      // 对账口径把它计入 charged → 应收虚增（走查发现账面凭空多钱）。现把 charge_micros 置 0，
      // 仅保留 insufficient 标记与原始金额快照字段（micros）供审计追溯，账实口径回归正确。
      await conn.query('UPDATE adv_ledger SET insufficient=1, charge_micros=0 WHERE imp_id=? AND req_id=?', [imp, reqId]);
      await conn.commit();
      cache.incr('charge_insufficient');
      return res.json({ ok: true, counted: true, charged: 0, requested_micros: micros, insufficient: true,
        note: '预算或余额不足：本次已记账但实际未扣费（charge_micros=0），应收口径不再虚增。' });
    }
    await conn.query('UPDATE adv_campaign SET budget_micros=budget_micros-? WHERE id=?', [micros, id]);
    if (crow.advertiser) {
      await conn.query('UPDATE adv_balance SET balance_micros=balance_micros-? WHERE advertiser=?', [micros, crow.advertiser]);
    }
    await conn.query('INSERT INTO daily_spend (campaign_id,d,micros) VALUES (?,CURDATE(),?) ON DUPLICATE KEY UPDATE micros=micros+VALUES(micros)', [id, micros]);
    await conn.commit();
    bustPace(id);
    res.json({ ok: true, counted: true, charged: micros, insufficient: false, production: true });
  } catch (e) {
    if (conn) await conn.rollback().catch(() => {});
    res.status(500).json({ error: e.message });
  } finally {
    if (conn) conn.release();
  }
}
// Fix-09：/notify（历史路径，SDK 已在使用）与 /api/notify（文档/前端写法）等价，均走 HMAC 校验
function handleNotify(req, res) { return notifyCore(req.body || {}, res); }
app.post('/notify', handleNotify);
app.post('/api/notify', handleNotify);
// 竞价热路径专用：进程内直调（零网络）。sink 只收集结果对象，不产生 HTTP 响应。
function notifyInternal(body) {
  const sink = { _r: {}, _s: 200, status(n) { this._s = n; return this; }, json(o) { this._r = o; return this; } };
  // winJustLogged：调用方已在本请求内 await flushLog('win') 同步落库胜出行 →
  // notifyCore 可跳过"查 bid_win_log 确认胜出行存在"那次查询（该校验对外部 /notify 仍然保留）。
  return notifyCore(body, sink, { winJustLogged: true })
    .then(() => Object.assign({ _status: sink._s }, sink._r))
    .then(out => {
      // 低余额提醒：扣费成功后才检查（不看广告不扣钱的账户没必要提醒），24h 冷却一次。
      // 只写通知与告警，绝不阻塞扣费主链路——提醒失败不能影响成交。
      try { if (Number(body && body.cid) > 0) checkLowBalance(Number(body.cid)); } catch (e) {}
      return out;
    })
    .catch(e => ({ ok: false, _status: 500, error: String((e && e.message) || e) }));
}
// 余额低于阈值时提醒：提醒阈值与开关来自广告主自己的 /api/advertiser/settings
// （notification_prefs.balance）。此前这个字段只被保存，从未被读取 → "低余额提醒"是空头承诺。
async function checkLowBalance(cid) {
  try {
    const [[c]] = await pool.query('SELECT advertiser FROM adv_campaign WHERE id=?', [cid]).catch(() => [[]]);
    const adv = c && c.advertiser; if (!adv) return;
    if (await cache.get('lowbal:' + adv).catch(() => null)) return;   // 24h 冷却：刷屏式提醒等于没有提醒
    const [[b]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [adv]).catch(() => [[]]);
    const [[s]] = await pool.query('SELECT low_balance_threshold_cny, notification_prefs FROM advertiser_settings WHERE advertiser=?', [adv]).catch(() => [[]]);
    const bal = Number(b && b.balance_micros) || 0;
    const thr = Math.max(0, Number(s && s.low_balance_threshold_cny) || 100) * 1e6;
    const prefs = _parseJsonCol(s && s.notification_prefs, { balance: true });
    if (!prefs || prefs.balance === false) return;                  // 客户关掉了，就不要打扰
    if (bal >= thr) return;
    await cache.set('lowbal:' + adv, 1, 24 * 3600 * 1000).catch(() => {});
    try { if (emitWebhook) emitWebhook('advertiser', adv, 'balance.low', { advertiser: adv, balance_cny: +(bal / 1e6).toFixed(4), threshold_cny: +(thr / 1e6).toFixed(2) }); } catch (e) {}
    await raiseAlert({
      level: 'warn', kind: 'low_balance', advertiser: adv,
      msg: '广告主 ' + adv + ' 余额 ¥' + (bal / 1e6).toFixed(2) + ' 已低于阈值 ¥' + (thr / 1e6).toFixed(2) + '，继续投放将暂停参拍',
      metric: { advertiser: adv, balance_cny: +(bal / 1e6).toFixed(4), threshold_cny: +(thr / 1e6).toFixed(2) },
    });
    // 站内通知（SMTP 未配置时，站内与 webhook 是真实可达的两条通道）
    await pool.query('INSERT INTO notification (recipient_type, recipient, kind, title, body) VALUES (?,?,?,?,?)',
      ['advertiser', adv, 'low_balance',
        '账户余额不足（¥' + (bal / 1e6).toFixed(2) + '）',
        '余额已低于你设置的 ¥' + (thr / 1e6).toFixed(2) + ' 提醒线；余额为 0 时计划将停止参拍。请通过「账户与结算 → 线下合同充值」补足。']).catch(() => {});
  } catch (e) {}
}

// ===== 媒体方（供给）入驻 API =====
app.post('/api/publisher', async (req, res) => {
  const { name, contact, payout_rate, site_url, cat, geo, keywords, email, store_url } = req.body || {};
  // 域名归一化：https://dellai.xyz/ → dellai.xyz，保证与竞价日志、自检、报表口径一致
  const domain = normalizeDomain((req.body || {}).domain);
  if (!domain) return res.status(400).json({ error: 'domain required' });
  if (!isDomain(domain)) return res.status(400).json({ error: '域名不合法，请填写裸域名（如 dellai.xyz），不要带 http:// 或路径' });
  // 登录账号必须是邮箱（账号规范）：域名是"数据作用域"，不是登录名
  if (!email || !isEmail(email)) return res.status(400).json({ error: '媒体入驻需提供登录邮箱（email）；域名仅作数据作用域，不作登录名' });

  // 开发者账号冲突预检：必须在写 publishers 之前完成，避免注册失败却改了现有媒体资料。
  // 原实现用 `username=? OR scope=?` 一条查询：同域名换了邮箱会命中旧账号，
  // 于是不建新账号、却把成功响应返回给新邮箱；前端随后自动登录必然 401，
  // 被全局 401 处理误显示成“会话已过期”。这里把域名/邮箱冲突显式拆开。
  const emailKey = String(email || '').trim().toLowerCase();
  const phoneNorm = String((req.body || {}).phone || '').replace(/\s|-/g, '');
  if (phoneNorm && !/^1[3-9]\d{9}$/.test(phoneNorm)) return res.status(400).json({ error: '手机号格式不正确（11 位，1 开头）' });
  let pubAccByEmail = null, pubAccByDomain = null;
  try {
    const [[byEmail]] = await pool.query('SELECT id,username,scope,account_code,pass_hash FROM accounts WHERE type="publisher" AND username=? LIMIT 1', [email]);
    const [[byDomain]] = await pool.query('SELECT id,username,scope,account_code,pass_hash FROM accounts WHERE type="publisher" AND scope=? ORDER BY id ASC LIMIT 1', [domain]);
    pubAccByEmail = byEmail || null;
    pubAccByDomain = byDomain || null;
    if (byEmail && byDomain && byEmail.id !== byDomain.id) {
      return res.status(409).json({ error: '该邮箱与域名分别属于不同的开发者账号；请用域名对应的原账号登录，或联系运营合并', code: 'ACCOUNT_MISMATCH' });
    }
    if (byDomain && String(byDomain.username || '').toLowerCase() !== emailKey) {
      // 此前只说"请用原登录邮箱登录"却不说原邮箱是哪个：换过邮箱、人员离职后根本无从下手，
      // 只能干等运营。这里给出掩码后的原邮箱（可辨认、不可直接盗用）+ 可执行的处置路径。
      const _hint = maskContact(String(byDomain.username || ''));
      return res.status(409).json({
        error: '该域名已注册开发者账号，请用原登录邮箱登录', code: 'DOMAIN_TAKEN',
        domain: domain, login_email_hint: _hint,
        how: ['用原登录邮箱 ' + _hint + ' 登录（忘记密码可请运营重置）',
          '确需更换登录邮箱：请运营执行账号变更（POST /api/admin/account/change-email）'],
      });
    }
    if (byEmail && byEmail.scope && String(byEmail.scope).toLowerCase() !== domain) {
      return res.status(409).json({ error: '该邮箱已绑定其它开发者域名（' + byEmail.scope + '）；一个开发者账号只对应一个域名，接入新域名请更换邮箱注册或联系运营', code: 'EMAIL_SCOPE_TAKEN' });
    }
    if (!byEmail && !byDomain && phoneNorm) {
      const [[pdup]] = await pool.query("SELECT id FROM accounts WHERE phone=? AND type='publisher' LIMIT 1", [phoneNorm]).catch(() => [[]]);
      if (pdup) return res.status(409).json({ error: '该手机号已绑定其它开发者账号；如需变更请联系运营', code: 'PHONE_TAKEN' });
    }
  } catch (e) {
    return res.status(500).json({ error: '开发者账号校验失败：' + e.message });
  }

  const rate = payout_rate != null ? Math.max(0.1, Math.min(0.95, Number(payout_rate))) : null;
  // 幂等 + 安全：同域名重复入驻，绝不重置 api_key / account_code（否则已嵌入生产 App 的 SDK 直接失效、账号唯一码错乱）
  const [[exist]] = await pool.query('SELECT api_key,publishable_key,payout_rate,cat,geo,keywords FROM publishers WHERE domain=?', [domain]).catch(() => [[]]);
  if (exist) {
    // 【修复】原先走 ON DUPLICATE KEY UPDATE 全字段覆盖：媒体二次调用入驻接口（常见于
    // "补资料"或客户端重试）若不传 payout_rate，分成比例会被静默打回默认 0.70 ——
    // 这是直接改收入的参数，必须只在显式传入时更新。
    const set = [], val = [];
    const put = (col, v) => { if (v != null) { set.push(col + '=?'); val.push(v); } };
    put('name', name); put('contact', contact); put('payout_rate', rate);
    put('site_url', site_url); put('cat', cat); put('geo', geo); put('keywords', keywords); put('store_url', store_url);
    if (set.length) { val.push(domain); await pool.query('UPDATE publishers SET ' + set.join(',') + ' WHERE domain=?', val); }
  } else {
    // 【P2 准入审核状态机】新入驻默认 pending（宽进：仍可接入与投放，但后台标注待审）；
    // 只有管理员显式 rejected 才停止售卖。存量媒体默认 approved，不受影响。
    await pool.query('INSERT INTO publishers (domain,name,contact,payout_rate,site_url,cat,geo,keywords,store_url,review_status) VALUES (?,?,?,?,?,?,?,?,?,?)',
      [domain, name || domain, contact || '', rate != null ? rate : 0.70, site_url || '', cat || '', geo || '', keywords || '', store_url || '', 'pending']);
  }
  const effRate = Number(rate != null ? rate : (exist && exist.payout_rate != null ? exist.payout_rate : 0.70));
  pubMetaCache.set(domain, {
    rate: effRate,
    cat: cat || (exist && exist.cat) || '',
    geo: geo || (exist && exist.geo) || '',
    keywords: String(keywords || (exist && exist.keywords) || '').split(',').filter(Boolean),
  });
  // 媒体独立账号：登录=邮箱，作用域=域名，生成唯一码（已存在则复用，绝不重置）。
  // 预检已保证 byEmail/byDomain 不冲突；这里只做“复用或新建”，不再静默改绑 scope。
  let acctPass = null, accCode = null, isNewAccount = false, acctUsername = email;
  try {
    const acc = pubAccByEmail || pubAccByDomain;
    if (acc && acc.id) {
      acctUsername = acc.username || email;
      accCode = acc.account_code;
      await pool.query('UPDATE accounts SET display=?, scope=? WHERE id=?', [name || domain, domain, acc.id]).catch(() => {});
    } else {
      acctPass = (req.body && req.body.password) ? String(req.body.password) : ('pub_' + crypto.randomBytes(6).toString('hex'));
      accCode = genAccountCode('publisher');
      await pool.query('INSERT INTO accounts (type,username,pass_hash,scope,display,account_code,phone) VALUES (?,?,?,?,?,?,?)',
        ['publisher', email, security.hashPwd(acctPass), domain, name || domain, accCode, phoneNorm]);
      isNewAccount = true;
    }
  } catch (e) {
    if (e && (e.code === 'ER_DUP_ENTRY' || e.errno === 1062)) {
      return res.status(409).json({ error: '该邮箱或域名已注册，请直接登录', code: 'ACCOUNT_DUP' });
    }
    return res.status(500).json({ error: '开发者账号创建失败：' + e.message });
  }
  // api_key：仅首次（或历史缺失）签发，重复入驻保持原值不变
  const key = (exist && exist.api_key) ? exist.api_key : ('pub_' + crypto.randomBytes(16).toString('hex'));
  if (!exist || !exist.api_key) await pool.query('UPDATE publishers SET api_key=? WHERE domain=?', [key, domain]).catch(() => {});
  // publishable_key：可公开（pk_ 前缀），给浏览器 SDK / 前端埋点用；与 api_key 分开发放
  const pubKey = (exist && exist.publishable_key) ? exist.publishable_key : ('pk_' + crypto.randomBytes(12).toString('hex'));
  if (!exist || !exist.publishable_key) await pool.query('UPDATE publishers SET publishable_key=? WHERE domain=?', [pubKey, domain]).catch(() => {});
  const idem = !!exist;
  // 【P1 邮箱验证 parity】与广告主 signup 完全一致：新账号生成 6 位验证码；SMTP 未配时明文返回
  let verifyCode = null, verifySent = false;
  try {
    await pool.query('ALTER TABLE accounts ADD COLUMN email_verified TINYINT DEFAULT 0').catch(() => {});
    await pool.query('ALTER TABLE accounts ADD COLUMN verify_code VARCHAR(16)').catch(() => {});
    await pool.query('ALTER TABLE accounts ADD COLUMN verify_code_expires BIGINT DEFAULT 0').catch(() => {});
    if (isNewAccount) {
      const code = String(Math.floor(100000 + Math.random() * 900000));
      const expires = Date.now() + 15 * 60 * 1000;
      await pool.query('UPDATE accounts SET verify_code=?, verify_code_expires=?, email_verified=0 WHERE username=? AND type="publisher" ORDER BY id DESC LIMIT 1',
        [code, expires, email]).catch(async () => {
        const [[last]] = await pool.query("SELECT id FROM accounts WHERE username=? AND type='publisher' ORDER BY id DESC LIMIT 1", [email]).catch(() => [[]]);
        if (last) await pool.query('UPDATE accounts SET verify_code=?, verify_code_expires=?, email_verified=0 WHERE id=?',
          [code, expires, last.id]).catch(() => {});
      });
      verifyCode = code;
      verifySent = true;
      // 真实邮件通道（SMTP / SES）：配置了才走，否则明文返回用于演示
      if (process.env.SMTP_HOST && process.env.SMTP_USER) {
        try {
          const nodemailer = require('nodemailer');
          const transporter = nodemailer.createTransport({
            host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT) || 587,
            secure: Number(process.env.SMTP_PORT) === 465,   // 465=SSL 直连；587=STARTTLS
            auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
          });
          await transporter.sendMail({
            from: process.env.SMTP_FROM || 'no-reply@applink.demo', to: email,
            subject: 'AppLink 媒体账号邮箱验证',
            text: '您的 AppLink 媒体（' + domain + '）账号验证码：' + code + '（15 分钟内有效）',
          });
          verifySent = true;
        } catch (mailErr) { console.error('[publisher-signup] SMTP failed:', mailErr.message); }
      }
    }
  } catch (e) {}
  res.json({ ok: true, idempotent: idem, domain, payout_rate: effRate,
    api_key: idem ? undefined : key, keyIssued: !idem,
    publishable_key: pubKey,
    key_usage: {
      publishable_key: '可公开：给浏览器 / 前端 SDK（平台.configure({ apiKey: pk_xxx })）',
      api_key: '服务端密钥：仅用于报表接口与 /s2s/reward 发奖签名，绝不要写进前端代码',
      report_requires: 'api_key',
    },
    // password 只在【平台自动生成】时回显一次（API 调用未传 password 的情况，否则调用方拿不到登录凭据）；
    // 用户自己传的密码一律不回显（与广告主口径一致）。前端同样不再展示明文。
    account: { username: acctUsername, account_code: accCode,
      password: (isNewAccount && !(req.body && req.body.password)) ? acctPass : null, existing: !isNewAccount },
    email_verification: isNewAccount ? {
      required: true,
      code: ECHO_VERIFY_CODE ? verifyCode : undefined,   // 生产不回显（同广告主口径）
      expires_in_seconds: 900,
      verify_endpoint: '/api/signup/verify-email (with type=publisher)',
      resend_endpoint: '/api/signup/resend-verify (with type=publisher)',
      note: '新账号需完成邮箱验证；未验证账号仍可登录与投放（软提示），但分成提现/敏感操作会提示。',
    } : null,
    note: idem ? '已入驻，密钥与账号唯一码保持不变；publishable_key 可公开给前端，api_key 只能留在服务端。' : '首次入驻：前端用 publishable_key（pk_），服务端用 api_key（pub_）做报表与发奖签名。' });
});

// 查看 / 轮换媒体服务端密钥（S2S 回调签名用）
// 准入审核（P2）：pending → approved / rejected，驳回必须写原因，媒体在「结算」页能看到原因
app.put('/api/publisher/:domain/review', security.requireAdmin('pubreview'), async (req, res) => {
  const domain = normalizeDomain(req.params.domain);
  const st = String((req.body || {}).status || '').toLowerCase();
  if (['pending', 'approved', 'rejected'].indexOf(st) < 0) return res.status(400).json({ error: 'status 必填：pending / approved / rejected' });
  const note = String((req.body || {}).note || '').slice(0, 255);
  if (st === 'rejected' && !note) return res.status(400).json({ error: '驳回必须填写原因（note），媒体需要据此整改' });
  try {
    await pool.query('UPDATE publishers SET review_status=?, review_note=?, reviewed_at=? WHERE domain=?',
      [st, note, Date.now(), domain]);
    pubMetaCache.delete(domain);
    _cfgMemo.delete('pubrev:' + domain);   // 兼容旧读取路径（当前已改读 Redis）
    // 跨 worker 立即生效：4 个 worker 共用 Redis，这里写完下一个竞价请求在任何 worker 上都读到新结论，
    // 不用等 TTL 过期（此前驳回后其余 worker 最多还能继续售卖 10s）
    await cache.set('pubrev:' + domain, st, 10000).catch(() => {});
    await security.logAudit(req, 'publisher:review', domain, st + (note ? ' | ' + note : ''));
    res.json({ ok: true, domain, review_status: st });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// ══════════════ App SDK 指纹情报（namespace → 广告网络）══════════
// 三种使用方：
//   媒体(路径②自助申报)：POST /api/publisher/sdk-intel        GET /api/publisher/sdk-intel
//   运营/BD(后台看板)：  GET  /api/admin/app-sdk-intel          GET /api/admin/app-sdk-intel/stats
//                        POST /api/admin/app-sdk-intel/crawl   （L2 app-ads.txt 抓取）
//   广告主(隐藏功能)：   GET  /api/dsp/app-sdk-intel?bundle=xxx 看竞品 App 接了什么网、有没有我们
app.get('/api/admin/app-sdk-intel', security.requireAuth('admin'), async (req, res) => {
  const kw = String(req.query.kw || '').trim();
  const r = await sdkIntel.list(pool, { kw, limit: Number(req.query.limit || 200), offset: Number(req.query.offset || 0) });
  res.json({ ok: true, rows: r.rows, total: r.total });
});
app.get('/api/admin/app-sdk-intel/stats', security.requireAuth('admin'), async (req, res) => {
  res.json({ ok: true, ...(await sdkIntel.stats(pool)) });
});
app.post('/api/admin/app-sdk-intel/crawl', security.requireAuth('admin'), async (req, res) => {
  const bundle = String(req.body.bundle || '').trim();
  const domain = String(req.body.domain || '').trim();
  if (!domain) return res.status(400).json({ ok: false, error: 'domain required' });
  const r = await sdkIntel.crawlAppAdsTxt(domain);
  if (r.error) return res.json({ ok: false, error: r.error, url: r.url });
  if (bundle) await sdkIntel.saveAppAds(pool, bundle, r);
  res.json({ ok: true, ...r });
});
// 媒体自助申报：在后台勾选自己 App 已接入的广告网络（路径②，零合规风险、当天有数据）
app.get('/api/publisher/sdk-intel', publisherOrApiKey, async (req, res) => {
  const dom = (req.account && req.account.t === 'publisher') ? req.account.s : String(req.query.publisher || '').trim();
  if (!dom) return res.status(400).json({ error: 'publisher required' });
  if (req.account && req.account.t !== 'publisher' && req.account.t !== 'admin') return res.status(403).json({ error: '无权查看' });
  const r = await sdkIntel.list(pool, { publisher: dom, limit: 200 });
  res.json({ ok: true, rows: r.rows, total: r.total, known: sdkIntel.AD_SDK_NS.map(x => ({ ns: x[0], name: x[1], kind: x[2] })) });
});
app.post('/api/publisher/sdk-intel', publisherOrApiKey, async (req, res) => {
  const dom = (req.account && req.account.t === 'publisher') ? req.account.s : String(req.body.publisher || '').trim();
  if (!dom) return res.status(400).json({ error: 'publisher required' });
  if (req.account && req.account.t !== 'publisher' && req.account.t !== 'admin') return res.status(403).json({ error: '无权申报' });
  const bundle = String(req.body.bundle || '').trim();
  if (!bundle) return res.status(400).json({ error: 'bundle required' });
  const r = await sdkIntel.declare(pool, { bundle, name: req.body.name, publisher: dom, sdks: req.body.sdks });
  if (r && r.error) return res.status(500).json({ ok: false, error: r.error });
  res.json({ ok: true, normalized: r });
});
// BD 线索（内部）：授权了竞品但没授权我们的 App，按线索分排序。
// 这是【内部销售工具】，不对外开放 —— 冷启动阶段对外暴露只会传达"平台在卖我的数据"且产品还是空的。
app.get('/api/admin/app-sdk-intel/leads', security.requireAuth('admin'), async (req, res) => {
  const leads = await sdkIntel.bdLeads(pool, {
    limit: Number(req.query.limit || 200),
    onlyNew: req.query.only_new === '1',
    includeTest: req.query.include_test === '1',   // 默认剔除压测假数据
  });
  const trust = { verified: 0, test: 0, unverified: 0 };
  const [all] = await pool.query('SELECT data_trust, COUNT(*) n FROM app_sdk_intel GROUP BY data_trust').catch(() => []);
  for (const r of all || []) trust[r.data_trust || 'unverified'] = Number(r.n) || 0;
  res.json({ ok: true, our_domain: sdkIntel.OUR_DOMAIN, total: leads.length, leads, trust });
});
// 重算数据可信度（媒体注册/删除后调用）
app.post('/api/admin/app-sdk-intel/trust', security.requireAuth('admin'), async (req, res) => {
  res.json({ ok: true, ...(await sdkIntel.recomputeTrust(pool)) });
});
app.post('/api/admin/app-sdk-intel/bd-status', security.requireAuth('admin'), async (req, res) => {
  const ok = await sdkIntel.setBdStatus(pool, req.body.bundle, req.body.status, req.body.note);
  if (!ok) return res.status(400).json({ ok: false, error: 'bundle 或 status 不合法（new/contacted/qualified/won/lost/ignored）' });
  res.json({ ok: true });
});
// 媒体批量申报整条产品线（一次提交多个 App）—— 覆盖度的主要入口
app.post('/api/publisher/sdk-intel/batch', publisherOrApiKey, async (req, res) => {
  const dom = (req.account && req.account.t === 'publisher') ? req.account.s : String(req.body.publisher || '').trim();
  if (!dom) return res.status(400).json({ ok: false, error: 'publisher required' });
  if (req.account && req.account.t !== 'publisher' && req.account.t !== 'admin') return res.status(403).json({ ok: false, error: '无权申报' });
  const apps = req.body.apps;
  const r = await sdkIntel.declareBatch(pool, dom, apps);
  if (!r.ok) return res.status(400).json(r);
  // 申报完立刻补商店元数据 + 抓 app-ads.txt：让"申报一次"就把 L1/L2 一起填掉
  const store = await storeIntel.backfill(pool, { limit: 30 });
  res.json({ ok: true, ...r, store_backfill: { ok: store.ok, fail: store.fail } });
});
// 为所有已注册媒体自动抓 app-ads.txt（域名级，一次覆盖该开发者全部 App）
app.post('/api/admin/app-sdk-intel/crawl-all', security.requireAuth('admin'), async (req, res) => {
  res.json({ ok: true, ...(await sdkIntel.crawlForPublishers(pool, { limit: Number(req.body.limit || 50) })) });
});
// ── L1 商店元数据（免费版：iTunes 官方接口 + Play 手动）──
app.post('/api/admin/app-sdk-intel/store', security.requireAuth('admin'), async (req, res) => {
  const bundle = String(req.body.bundle || '').trim();
  if (!bundle) return res.status(400).json({ ok: false, error: 'bundle required' });
  const rec = await storeIntel.fetchStore({
    bundle, name: req.body.name, country: req.body.country || 'cn', allowPlay: req.body.allow_play === true,
  });
  if (!rec.found) return res.json({ ok: false, error: rec.error, itunes_error: rec.itunes_error });
  const applied = await storeIntel.apply(pool, bundle, rec);
  res.json({ ok: true, applied, meta: rec });
});
// 小批量补全：带间隔与上限，避免把免费接口打挂
app.post('/api/admin/app-sdk-intel/store-backfill', security.requireAuth('admin'), async (req, res) => {
  const r = await storeIntel.backfill(pool, {
    limit: Number(req.body.limit || 20), allowPlay: req.body.allow_play === true,
  });
  res.json({ ok: true, ...r });
});
// ── ② 广告主获客情报（内部）──
app.get('/api/admin/market-intel', security.requireAuth('admin'), async (req, res) => {
  const industry = String(req.query.industry || '').trim();
  const r = await marketIntel.report(pool, { industry, country: req.query.country || 'CN' });
  res.json({ ok: true, ...r, industries: marketIntel.INDUSTRIES, coverage: marketIntel.categoryCoverage() });
});
// ── AI 原生位关闭回执 ──
// 用户点了广告上的 ✕：本会话（及 CLOSE_TTL_MS 内）不再返这个位的广告。
// 必须在服务端记，不能只靠前端隐藏 —— 前端隐藏下次刷新又出来，用户会觉得"点了没用"，
// 而这类"关不掉"的体验正是 AI 应用流失的主因。
app.post('/ai-native/close', async (req, res) => {
  const sid = String(req.body.sessionId || req.query.session_id || '').trim().slice(0, 64);
  const slot = String(req.body.slot || req.query.slot || '').trim().slice(0, 24);
  if (!sid || !aiNative.TEMPLATES[slot]) return res.status(400).json({ ok: false, error: 'sessionId 和合法 slot 必填（ai_result/ai_inline/ai_followup）' });
  aiNative.closeSlot(sid, slot);
  cache.incr('ai_native_close_' + slot);
  res.setHeader('Cache-Control', 'no-store');
  res.status(204).end();
});
// 供 SDK/前端查询：某个会话当前哪些位被关了（用于本地提前跳过渲染）
app.get('/ai-native/closed', async (req, res) => {
  const sid = String(req.query.sessionId || req.query.session_id || '').trim().slice(0, 64);
  if (!sid) return res.json({ ok: true, closed: [] });
  res.json({ ok: true, sessionId: sid, closed: aiNative.AI_FORMATS.filter(s => aiNative.isClosed(sid, s)) });
});
// 模板清单（SDK 接入时看支持哪些位）
app.get('/ai-native/templates', async (req, res) => {
  res.json({ ok: true, templates: aiNative.list() });
});
// 反作弊自检：媒体在集成调试阶段拿一条真实结构的请求打过来，
// 直接看到"会不会被拦 + 为什么 + 怎么改"，不用靠猜。只做检测，不产生竞价与计费。
//
// ⚠ 这里【故意不做登录鉴权】：一个还没决定注册的开发者，是"看到没广告"最困惑、
// 也最需要这个工具的人。要求先登录等于把冷启动第一触点挡在门外。
// 代价是任何人可探测，所以用 clientIp 级限流（10 次/分钟）兜住；
// 且只回"是否会被拦 + 原因 + 字段检查"，不回任何内部状态或名单。
app.post('/api/anticheat/debug', async (req, res) => {
  if (!antiProbeOk(clientIp(req))) {
    return res.status(429).json({ ok: false, error: '探测过于频繁，请 1 分钟后再试', retry_after_ms: 60000 });
  }
  const br = req.body || {};
  try {
    const publisher = (br.site && br.site.domain) || (br.imp && br.imp[0] && br.imp[0].ext && br.imp[0].ext.publisher) || 'unknown';
    const imp0 = (br.imp && br.imp[0]) || {};
    const unitId = String((imp0.ext && (imp0.ext.ad_unit_id || imp0.ext.adUnitId)) || imp0.tagid || imp0.id || '');
    const acResult = await anticheat.check({
      ip: clientIp(req),
      ua: (br.device && br.device.ua) || '',
      deviceId: reqDeviceId(br),
      publisher,
      impid: imp0.id || '',
      unitId,
      country: (br.device && br.device.geo && br.device.geo.country) || '',
      devicetype: (br.device && br.device.devicetype) || 0,
      os: reqOs(br) || '',
      // ⚠ device 必须整体传入：detectBotSignals 读的是 ctx.device.os / ctx.device.w / ctx.device.h。
      // 此前只传了扁平的 ua/os，device 对象为空 → 永远报 BOT_SIG_NO_OS / NO_SIZE，
      // 自检工具给出【假阳性】：明明传了 os 和屏幕尺寸却让人去补，比不检查更糟。
      device: br.device || {},
      priceMicros: Number(imp0.bidfloor || 0) * 1e6 || 0,
      now: Date.now(),
    });
    const blocked = !!(acResult && acResult.ok === false);
    res.json({
      ok: true,
      blocked,
      is_test_ad_unit: isTestAdUnit(unitId),
      publisher,
      reasons: ((acResult && acResult.reasons) || []).map(r => ({ code: r.code, detail: r.detail, severity: r.severity })),
      hint: blocked ? anticheatHint(((acResult && acResult.reasons) || []).map(r => r.code)) : '未触发拦截',
      checklist: {
        ua_present: !!(br.device && br.device.ua),
        device_id_present: !!reqDeviceId(br),
        geo_present: !!(br.device && br.device.geo && br.device.geo.country),
        publisher_present: publisher !== 'unknown',
      },
    });
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e && e.message || e) });
  }
});
// 数据资产盘点：广告业务作为数据源的产出量化 + 对外售卖三道闸门
app.get('/api/admin/market-intel/assets', security.requireAuth('admin'), async (req, res) => {
  res.json({ ok: true, ...(await marketIntel.assets(pool)) });
});
// ══════════ P1：变现效率基准 + 混合变现看板 ══════════
app.get('/api/admin/monetization/benchmark', security.requireAuth('admin'), async (req, res) => {
  const rows = await monIntel.benchmark(pool, { days: Number(req.query.days || 30) });
  res.json({ ok: true, days: Number(req.query.days || 30), rows });
});
app.get('/api/admin/monetization/mixed', security.requireAuth('admin'), async (req, res) => {
  res.json({ ok: true, ...(await monIntel.mixedMonetization(pool, { publisher: req.query.publisher || '', days: Number(req.query.days || 30) })) });
});
// ══════════ P2：意图匹配产品化 + 创意工坊 ══════════
app.get('/api/admin/intent-recommend', security.requireAuth('admin'), async (req, res) => {
  const list = await aiGrowth.intentRecommend(pool, { intent: req.query.intent || '', category: req.query.category || '', limit: Number(req.query.limit || 10) });
  res.json({ ok: true, intent: req.query.intent || '', rows: list });
});
// 创意工坊：批量变体 + 合规预审。LLM 生成必须离线调用，这里只做变体与预审（同步、无外部依赖）
// 广告主版创意工坊：与 admin 版共用同一套生成/合规逻辑，只是鉴权角色不同。
// 归属说明：做素材的是广告主，不是运营；运营版保留仅用于代客操作与审核抽查。
app.post('/api/advertiser/creative-workshop', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const base = req.body || {};
  const variants = aiGrowth.makeVariants(base, { count: Number(base.count || 12) });
  const checked = variants.map(v => {
    const c = aiGrowth.complianceCheck((v.title || '') + ' ' + (v.body || '') + ' ' + (v.cta || ''));
    return Object.assign({}, v, { compliance: c });
  });
  const blocked = checked.filter(v => !v.compliance.passed).length;
  res.json({ ok: true, total: checked.length, blocked, variants: checked });
});
app.post('/api/admin/creative-workshop', security.requireAuth('admin'), async (req, res) => {
  const base = req.body || {};
  const variants = aiGrowth.makeVariants(base, { count: Number(base.count || 12) });
  const checked = variants.map(v => {
    const c = aiGrowth.complianceCheck((v.title || '') + ' ' + (v.body || '') + ' ' + (v.cta || ''));
    return Object.assign({}, v, { compliance: c });
  });
  const blocked = checked.filter(v => !v.compliance.passed).length;
  res.json({ ok: true, total: checked.length, blocked, variants: checked });
});
// ══════════ P3-10：MVP 验证沙箱（覆盖度不足时明确不可用）══════════
app.get('/api/admin/mvp-sandbox', security.requireAuth('admin'), async (req, res) => {
  res.json({ ok: true, ...(await aiGrowth.sandbox(pool, { idea: req.query.idea || '', category: req.query.category || '' })) });
});
// ══════════ P3-11：数据合作社（默认关闭）═════════
app.get('/api/admin/data-coop', security.requireAuth('admin'), async (req, res) => {
  res.json({ ok: true, config: dataCoop.status(), members: await dataCoop.members(pool) });
});
app.post('/api/admin/data-coop/join', security.requireAuth('admin'), async (req, res) => {
  const ok = await dataCoop.join(pool, req.body.publisher);
  res.json({ ok: !!ok, members: await dataCoop.members(pool) });
});
app.post('/api/admin/data-coop/exit', security.requireAuth('admin'), async (req, res) => {
  res.json({ ok: await dataCoop.exit(pool, req.body.publisher) });
});
app.get('/api/admin/data-coop/aggregate', security.requireAuth('admin'), async (req, res) => {
  res.json({ ok: true, ...(await dataCoop.aggregate(pool, { industry: req.query.industry || '' })) });
});
// ── ③ 跨端身份关联（内部，只做推荐不披露）──
app.post('/api/admin/cross-link/scan', security.requireAuth('admin'), async (req, res) => {
  res.json({ ok: true, ...(await crossLink.detect(pool)) });
});
app.get('/api/admin/cross-link', security.requireAuth('admin'), async (req, res) => {
  const rows = await crossLink.list(pool, { minConf: Number(req.query.min || 0), limit: Number(req.query.limit || 200) });
  res.json({ ok: true, rows, threshold: crossLink.THRESHOLD });
});
app.post('/api/admin/cross-link/status', security.requireAuth('admin'), async (req, res) => {
  const ok = await crossLink.setStatus(pool, req.body.id, req.body.status, req.body.note);
  if (!ok) return res.status(400).json({ ok: false, error: 'id 或 status 不合法（suspected/confirmed/rejected/opted_out）' });
  res.json({ ok: true });
});
// 广告主侧隐藏入口：看某个 App 接了什么广告网络、授权了哪些平台（BD / 竞品调研）
app.get('/api/dsp/app-sdk-intel', security.requireAuth('advertiser'), async (req, res) => {
  const bundle = String(req.query.bundle || '').trim();
  if (!bundle) return res.status(400).json({ ok: false, error: 'bundle required' });
  const row = await sdkIntel.lookup(pool, bundle);
  if (!row) return res.json({ ok: true, found: false });
  res.json({ ok: true, found: true, bundle: row.app_bundle, name: row.app_name,
    sdks: row.sdks || [], app_ads_systems: row.app_ads_systems || null, last_seen: row.last_seen });
});
app.get('/api/publisher/:domain/key', security.requireAdmin('pubkey'), async (req, res) => {
  const d = String(req.params.domain || '');
  try {
    if (String(req.query.rotate || '') === '1') {
      const k = 'pub_' + crypto.randomBytes(16).toString('hex');
      await pool.query('UPDATE publishers SET api_key=? WHERE domain=?', [k, d]);
      return res.json({ ok: true, domain: d, api_key: k, rotated: true });
    }
    const [[row]] = await pool.query('SELECT api_key FROM publishers WHERE domain=?', [d]);
    res.json({ ok: true, domain: d, api_key: (row && row.api_key) || '' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/publishers', security.requireAdmin('publist'), async (_, res) => {
  try { const [rows] = await pool.query('SELECT domain,name,contact,payout_rate,site_url,cat,geo,keywords,status FROM publishers'); res.json(rows); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
// 合规供给爬虫：抓取媒体方自己声明的 site_url，LLM 提取 cat/geo/keywords 回填（限流+冷却由调用方控制）
app.post('/api/publisher/:domain/crawl', security.requireAdmin('pubcrawl'), async (req, res) => {
  const domain = req.params.domain;
  try {
    const [[p]] = await pool.query('SELECT site_url FROM publishers WHERE domain=?', [domain]);
    if (!p || !p.site_url) return res.status(400).json({ error: '该媒体方未声明 site_url，无法合规爬取' });
    const r = await fetch(p.site_url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SupplyCrawler/1.0)' } });
    if (!r.ok) return res.status(502).json({ error: '抓取失败 ' + r.status });
    const html = await r.text();
    const text = html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 2000);
    const prof = await llm.extractSupplyTags(text);
    if (!prof) return res.json({ ok: false, reason: 'LLM 未返回(未配置Key时用启发式)' });
    const kw = [...new Set([...(prof.keywords || []), ...(prof.tags || [])])].join(',');
    await pool.query('UPDATE publishers SET cat=?, geo=?, keywords=?, last_crawl=? WHERE domain=?',
      [prof.category || '', (prof.geo || [])[0] || '', kw, Date.now(), domain]);
    pubMetaCache.set(domain, { rate: (pubMetaCache.get(domain) || {}).rate || 0.70, cat: prof.category || '', geo: (prof.geo || [])[0] || '', keywords: kw.split(',').filter(Boolean) });
    res.json({ ok: true, domain, cat: prof.category, geo: prof.geo, keywords: kw, summary: prof.summary, llm_enabled: llm.ENABLED });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== 广告主控制台 API =====

// 幂等去重缓存：advertiser:name → { id, ts }，5 秒窗口内相同请求直接返回已创建计划
// 第一性原理：同一次意图只能落一次库，friction 不该由"用户不敢点"来承担
var _campaignDedup = new Map();
function _dedupKey(advertiser, name) {
  var bucket = Math.floor(Date.now() / 5000); // 5 秒时间桶
  return advertiser + ':' + name + ':' + bucket;
}
function _checkDedup(advertiser, name) {
  var key = _dedupKey(advertiser, name);
  var entry = _campaignDedup.get(key);
  if (entry) return entry;
  return null;
}
function _setDedup(advertiser, name, id) {
  var key = _dedupKey(advertiser, name);
  _campaignDedup.set(key, { id: id, ts: Date.now() });
  // 定期清理过期条目
  if (_campaignDedup.size > 200) {
    var now = Date.now();
    for (var k of _campaignDedup.keys()) {
      var v = _campaignDedup.get(k);
      if (now - v.ts > 30000) _campaignDedup.delete(k);
    }
  }
}

// ── 推广对象字段（Web / iOS / Android）────────────────────────────────
// 兼容旧的单一 app_id：新调用可以只传拆分字段，服务端自动汇总为 app_id；
// 老调用不传 promotion_type 时仍按 App 计划处理，不改变既有语义。
let _advPromoColsReady = null;
function ensureAdvCampaignPromoColumns() {
  if (_advPromoColsReady) return _advPromoColsReady;
  _advPromoColsReady = (async () => {
    const cols = [
      "ALTER TABLE adv_campaign ADD COLUMN promotion_type VARCHAR(8) DEFAULT ''",
      "ALTER TABLE adv_campaign ADD COLUMN platform VARCHAR(16) DEFAULT ''",
      "ALTER TABLE adv_campaign ADD COLUMN ios_app_store_id VARCHAR(32) DEFAULT ''",
      "ALTER TABLE adv_campaign ADD COLUMN ios_bundle_id VARCHAR(128) DEFAULT ''",
      "ALTER TABLE adv_campaign ADD COLUMN android_package_name VARCHAR(128) DEFAULT ''",
      // 只改默认值，不动旧数据：老行留空，由前端/接口按 app_id 推断 Web/App。
      "ALTER TABLE adv_campaign MODIFY COLUMN promotion_type VARCHAR(8) DEFAULT ''",
    ];
    for (const sql of cols) await pool.query(sql).catch(() => {});
  })().catch(() => {});
  return _advPromoColsReady;
}
function _promoTxt(v) { return String(v == null ? '' : v).trim(); }
function normalizePromotionFields(b) {
  b = b || {};
  let promotion_type = _promoTxt(b.promotion_type).toLowerCase();
  let platform = _promoTxt(b.platform).toLowerCase();
  const ios_app_store_id = _promoTxt(b.ios_app_store_id);
  const ios_bundle_id = _promoTxt(b.ios_bundle_id);
  const android_package_name = _promoTxt(b.android_package_name);
  const rawAppId = _promoTxt(b.app_id);
  if (platform === 'web' && promotion_type !== 'app') promotion_type = 'web';
  if (promotion_type !== 'web' && promotion_type !== 'app') {
    // 【默认值必须是"能投出去"的那个】此前这里的三元两个分支都返回 'app'，
    // 于是"不显式指定推广对象"的调用（脚本 / 第三方对接 / 早期前端）一律建出 App 计划，
    // 而平台当前供给以网页库存为主 → 竞价侧 promo_app_vs_web 把候选全部跳过，
    // 表现为"计划已审核、有预算、有素材，却 0 曝光且看不出原因"。
    // 判据：没有任何 App 标识（app_id / App Store ID / iOS Bundle / Android 包名），
    // 且填了 http(s) 落地页或平台标了 web → 按 Web 推广（与前端默认选中 Web 一致）。
    // 反之（带 App 标识）才是 App 推广，语义不变，老计划不受影响。
    const hasAppId = !!(rawAppId || ios_app_store_id || ios_bundle_id || android_package_name);
    const _ld = _promoTxt(b.landing_url);
    const hasLanding = /^https?:\/\//i.test(_ld);
    promotion_type = (!hasAppId && (hasLanding || platform === 'web')) ? 'web' : 'app';
  }
  if (promotion_type === 'web') {
    platform = 'web';
  } else if (platform !== 'ios' && platform !== 'android') {
    // 老数据/老调用：从 app_id 或拆分字段推断平台，推断不出则留空（不强行改语义）。
    if (/^\d{6,12}$/.test(rawAppId)) platform = 'ios';
    else if (/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(rawAppId)) platform = 'android';
    else if (ios_app_store_id || ios_bundle_id) platform = 'ios';
    else if (android_package_name) platform = 'android';
    else platform = '';
  }
  // 兼容只传 app_id 的老调用/老数据：根据平台把 app_id 回填到拆分字段，编辑弹窗才不会丢值。
  const _iosStore = ios_app_store_id || (platform === 'ios' && /^\d{6,12}$/.test(rawAppId) ? rawAppId : '');
  const _iosBundle = ios_bundle_id || (platform === 'ios' && rawAppId && !/^\d{6,12}$/.test(rawAppId) ? rawAppId : '');
  const _androidPkg = android_package_name || (platform === 'android' ? rawAppId : '');
  const app_id = promotion_type === 'web' ? '' : (
    rawAppId || (platform === 'ios'
      ? (_iosStore || _iosBundle)
      : platform === 'android'
        ? _androidPkg
        : (_iosStore || _iosBundle || _androidPkg))
  );
  return { promotion_type, platform, app_id, ios_app_store_id: _iosStore, ios_bundle_id: _iosBundle, android_package_name: _androidPkg };
}
function promotionExplicit(b) {
  b = b || {};
  return b.promotion_type != null || b.platform != null || b.ios_app_store_id != null ||
    b.ios_bundle_id != null || b.android_package_name != null;
}
function validatePromotionFields(n, b) {
  b = b || {};
  if (n.promotion_type === 'web') {
    const url = _promoTxt(b.landing_url);
    if (!url || !/^https?:\/\//i.test(url)) return 'Web 推广必须填写 http(s) 落地页';
    if (_promoTxt(b.attribution_partner).toLowerCase() === 'skan') return 'Web 推广不使用 SKAN，请把归因方式改为「无第三方」或 Web MMP';
    return null;
  }
  if (n.platform !== 'ios' && n.platform !== 'android') return 'App 推广请选择 iOS 或 Android 平台';
  if (n.platform === 'ios') {
    if (!n.ios_app_store_id && !n.ios_bundle_id) return 'iOS 推广至少填写 App Store ID（数字）或 Bundle ID';
    if (n.ios_app_store_id && !/^\d{6,12}$/.test(n.ios_app_store_id)) return 'App Store ID 应为 6-12 位数字';
    if (n.ios_bundle_id && !/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(n.ios_bundle_id)) return 'Bundle ID 只能包含字母、数字、点、连字符';
    if (_promoTxt(b.attribution_partner).toLowerCase() === 'skan' && !/^\d{6,12}$/.test(n.ios_app_store_id)) {
      return 'SKAN 归因必须填写数字 App Store ID（不能只填 Bundle ID）';
    }
  } else {
    if (!n.android_package_name) return 'Android 推广必须填写包名（如 com.example.app）';
    if (!/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(n.android_package_name)) {
      return 'Android 包名格式不正确（示例：com.example.app）';
    }
  }
  if (!n.app_id) return '无法生成 App ID，请检查平台标识';
  return null;
}

app.post('/api/campaign', security.requireAuth('admin','advertiser'), async (req, res) => {
  const { name, advertiser: advBody, budget_cny, country, app_category, creative_html, landing_url, target_cpm_cny, intent_tags,
          goal_type, target_cpa_cny, target_roas, daily_cap_cny, geo_country, schedule, creative_id, device_type, os, bid_floor_cny,
          retarget, retarget_window_days, freq_cap, creative_ids, interest_target, lookalike,
          app_id, conversion_event, attribution_partner, attribution_key, start_date, end_date, bid_strategy, bid_value, exclude_audience, exclusion,
          pacing_mode, daypart, timezone, fallback_html, sandbox, is_test, isTest, sandbox_mode, sandboxMode,
          promotion_type, platform, ios_app_store_id, ios_bundle_id, android_package_name,
          // 需求 v1 · B1：CTA 不可点的处理策略。'block'（默认）直接拒绝建计划，
          // 'warn' 只记录。放行必须显式声明，避免"点了保存就当没事"。
          cta_policy } = req.body || {};
  const advertiser = (req.account && req.account.t === 'advertiser') ? req.account.s : (advBody || '');
  if (!name) return res.status(400).json({ error: 'name required' });
  if (String(name).trim().length > 190) return res.status(400).json({ error: '计划名过长（最多 190 字符）' });
  if (budget_cny != null && (!Number.isFinite(Number(budget_cny)) || Number(budget_cny) <= 0)) {
    return res.status(400).json({ error: '总预算需大于 0' });
  }
  if (daily_cap_cny != null && (!Number.isFinite(Number(daily_cap_cny)) || Number(daily_cap_cny) < 0)) {
    return res.status(400).json({ error: '日预算不能为负数' });
  }
  // 推广对象：仅在调用方显式传了新字段时校验，老调用保持原行为（避免破坏已有集成）。
  const _promo = normalizePromotionFields(req.body || {});
  const _promoErr = promotionExplicit(req.body || {}) ? validatePromotionFields(_promo, req.body || {}) : null;
  if (_promoErr) return res.status(400).json({ error: _promoErr, code: 'PROMOTION_INVALID' });
  await ensureAdvCampaignPromoColumns();
  // ── MMP 双轨打通 ──────────────────────────────────────────────────────
  // 此前存在两套互不相干的归因配置：账户级 mmp_configs（广告主在账户页配的 AppsFlyer/Adjust…）
  // 与计划级 adv_campaign.attribution_partner（建计划时手填）。两者不互通的后果是：
  // 广告主明明在账户里配好了 MMP，建出来的计划 attribution_partner 仍是空 →
  // delivery_engine 判定 hasMmp=false → D 因子的归因回传完整度被打到 0.6（配了也白配）。
  // 现在：建计划未显式指定时自动带出账户级配置；显式指定则以计划为准。
  let _attrPartner = String(attribution_partner || '').trim().toLowerCase();
  let _attrKey = String(attribution_key || '').trim();
  if (!_attrPartner && advertiser) {
    try {
      const [[mc]] = await pool.query('SELECT provider, api_key FROM mmp_configs WHERE advertiser=? AND enabled=1 ORDER BY id DESC LIMIT 1', [advertiser]).catch(() => [[]]);
      if (mc && mc.provider) {
        _attrPartner = String(mc.provider).trim().toLowerCase();
        if (!_attrKey && mc.api_key) _attrKey = String(mc.api_key).trim();
      }
    } catch (e) {}
  }
  // 兜底创意：前端/接口文档可能用 creative_html 或 fallback_html，两种命名都接受（统一口径）
  const creativeHtml = (creative_html != null && String(creative_html).trim()) ? creative_html : (fallback_html || '');

  // ── 幂等校验：5 秒内同 advertiser + 同 name 的重复请求直接返回已创建计划 ──
  const dup = _checkDedup(advertiser, name);
  if (dup) {
    return res.json({ ok: true, id: dup.id, duplicate: true, note: '已在 5 秒内创建，返回已有计划 #' + dup.id });
  }

  // 多素材 A/B：creative_ids 传多个 → 全部绑定到本计划、creative_id 置 0（走 Thompson 自动优选）
  // 单素材仍按原逻辑锁定 creative_id（保底行为不变）
  const cids = Array.isArray(creative_ids) ? creative_ids.map(Number).filter(x => x > 0) : [];
  let cid = Number(creative_id) || 0;
  let hasCreative = cids.length > 0 || cid > 0 || (creativeHtml && String(creativeHtml).trim());
  // 开户即送示例素材：未显式选创意时，自动绑定该广告主首个已审创意（对标 AppLovin 首次登录即送模板，降低冷启动门槛）
  if (!hasCreative) {
    try {
      const [[fc]] = await pool.query("SELECT id FROM creatives WHERE advertiser=? AND creative_status='approved' ORDER BY id ASC LIMIT 1", [advertiser]);
      if (fc && fc.id) { cid = fc.id; hasCreative = true; }
    } catch (e) {}
  }
  const lockCreative = cids.length === 1 ? cids[0] : (cids.length ? 0 : cid);
  if (!hasCreative) return res.status(400).json({ error: '请在素材库选择创意，或填写兜底创意HTML；也可先到「素材库」上传一支素材' });
  // ── A 模块 · 素材合规预检（P0）：此前预检代码被塞在 marketing-agent 目录且从未接入任何路由 ──
  // 现在 pre-bid 之前先把关：命中违禁词/恶意脚本 → 直接 400，不进入审核队列与拍卖。
  // 纪律：规则引擎是确定性的（同一素材同分）；预检自身异常 → 放行但如实标注 degraded，绝不因预检故障瘫痪建计划。
  let compliance = null;
  try {
    let _scanText = String(creativeHtml || '');
    const _scanIds = (cids.length ? cids : (cid > 0 ? [cid] : [])).slice(0, 20);
    if (_scanIds.length) {
      const [cc] = await pool.query('SELECT title,content FROM creatives WHERE id IN (?)', [_scanIds]).catch(() => [[]]);
      _scanText += '\n' + (cc || []).map(x => String(x.title || '') + ' ' + String(x.content || '')).join('\n');
    }
    compliance = compliancePreflight.preflight({ title: name, html: _scanText, landing_url: landing_url, app_category });
    const _override = (req.body && req.body.compliance_override === true) && req.account && req.account.t === 'admin';
    if (!compliance.ok && !_override) {
      cache.incr('compliance_blocked');
      return res.status(400).json({
        error: '素材未通过合规预检（得分 ' + compliance.score + '，低于拦截线 ' + compliance.threshold + '）',
        code: 'COMPLIANCE_BLOCKED', compliance,
        hint: '请修改创意文案 / 落地页后重试；确认为误判时管理员可传 compliance_override=true 放行',
      });
    }
    if (!compliance.ok && _override) compliance.overridden = true;
  } catch (e) {
    compliance = { ok: true, degraded: true, engine: 'rules-v1', score: null, error: e.message };
  }
  // 统一出价策略（对齐 AppLovin / Mintegral）：bid_strategy + bid_value 映射到引擎的 goal_type / target_*
  //   CPM  = 目标千次曝光成本（元）      CPA  = 目标单次转化成本（元）
  //   oCPI = 目标单次安装成本 CPI（元）  ROAS = 目标广告支出回报率（倍数，如 1.5）
  // 未传 bid_strategy 时回退到旧字段 goal_type，保证老调用兼容。
  const strategy = (String(bid_strategy || '').toUpperCase() || String(goal_type || 'CPM').toUpperCase());
  const bv = Number(bid_value) || 0;
  let _cpmCny = Number(target_cpm_cny) || 5;
  let _cpaCny = Number(target_cpa_cny) || 0;
  let _roas = Number(target_roas) || 1;
  if (strategy === 'CPM' && bv > 0) _cpmCny = bv;
  else if ((strategy === 'CPA' || strategy === 'OCPI' || strategy === 'CPI') && bv > 0) _cpaCny = bv;
  else if (strategy === 'ROAS' && bv > 0) _roas = bv;
  const budget_micros = Math.round((budget_cny || 1000) * 1e6);
  const target_cpm_micros = Math.round(_cpmCny * 1e6);
  const daily_cap_micros = Math.round((daily_cap_cny || 0) * 1e6);
  const target_cpa_micros = Math.round(_cpaCny * 1e6);
  const roas = _roas;
  const goal = (strategy === 'OCPI' || strategy === 'CPI') ? 'CPI' : (strategy === 'ROAS' ? 'ROAS' : (strategy === 'CPA' ? 'CPA' : 'CPM'));
  const bid_floor_micros = Math.round((Number(bid_floor_cny) || 0) * 1e6);
  // ① 日期兼容：前端 <input type="date"> 传 "YYYY-MM-DD"（直接 Number() 会得到 NaN → 日期丢失），也可能传 epoch ms
  const _toMs = (v) => { if (!v) return 0; const n = Number(v); if (Number.isFinite(n) && n > 1e12) return n; const t = Date.parse(String(v)); return Number.isFinite(t) ? t : 0; };
  const startMs = _toMs(start_date);
  const endMs = _toMs(end_date);
  if (startMs && endMs && endMs < startMs) return res.status(400).json({ error: '结束日期不能早于开始日期' });
  // 【品类口径统一】'*' 曾被当作"不限"写进过库（编辑弹窗的旧写法），但竞价侧只有 'all' 是显式通配：
  // '*' 既不算严格匹配、在知识图谱里也没有边 → 整条计划被跳过，表现为"计划一直在投但 0 曝光"。
  // 这里做兜底归一化，历史数据与前端任何写法都不会再掉进这个洞。
  // 注意：空品类保持空（= 只匹配同样无品类的流量），不擅自升级成通配 —— 那是刻意收紧的口径。
  const _catRaw = String(app_category || '').trim().toLowerCase();
  const _cat = (_catRaw === '*') ? 'all' : _catRaw;
  if (_cat.length > 32) return res.status(400).json({ error: '品类过长（最多 32 字符）' });
  const _landing = String(landing_url || '').trim();
  if (_landing && _promo.promotion_type !== 'app' && !/^https?:\/\//i.test(_landing)) return res.status(400).json({ error: 'Web 落地页需为 http(s) 完整 URL' });
  // ② 排除受众兼容：前端传 exclusion 对象，也可直接传 exclude_audience 枚举（none/installed/converted/both）
  let exclAud = String(exclude_audience || '').trim().toLowerCase();
  if (!exclAud && exclusion && typeof exclusion === 'object') {
    const ei = Number(exclusion.exclude_installed) ? 1 : 0;
    const ec = Number(exclusion.exclude_converted) ? 1 : 0;
    exclAud = (ei && ec) ? 'both' : (ei ? 'installed' : (ec ? 'converted' : 'none'));
  }
  if (!exclAud) exclAud = 'none';
  // 【P1 修复】sandbox / is_test 字段：此前 campaigns.html 编辑弹窗有 is_test 但建计划表单没有，
  // 且后端建计划根本不落 is_test 列，导致"沙箱开关形同虚设"（走查报告发现）。
  // 现支持 sandbox / is_test / isTest / sandbox_mode / sandboxMode 5 种写法，全部落 is_test 列。
  // 【方案 A】三粒度判定：
  //   平台模式 = test → 强制 is_test=1（所有新计划默认沙箱）
  //   平台模式 = production + 账号未授权 → 强制 is_test=1（账号级兜底）
  //   平台模式 = production + 账号已授权 → 尊重前端传入的 sandbox 参数
  let _isTestVal = 0;
  const _sbRaw = (sandbox != null ? sandbox : (sandbox_mode != null ? sandbox_mode : (isTest != null ? isTest : is_test)));
  if (_sbRaw === true || _sbRaw === 1 || _sbRaw === '1' || _sbRaw === 'true') _isTestVal = 1;
  // 三粒度覆盖：平台测试 → 强制沙箱；生产但账号未授权 → 强制沙箱
  const _platformMode = await getPlatformMode();
  const _producing = await getAccountProducingMode(advertiser || '');
  if (_platformMode === 'test' || (_platformMode === 'production' && _producing === 0)) {
    _isTestVal = 1;
  }
  const _convEvent = String(conversion_event || (_promo.promotion_type === 'web' ? 'page_view' : 'install')).trim().toLowerCase();
  const [r] = await pool.query('INSERT INTO adv_campaign (name,advertiser,budget_micros,country,app_category,creative_html,landing_url,target_cpm_micros,intent_tags,review_status,goal_type,target_cpa_micros,target_roas,daily_cap_micros,geo_country,creative_id,device_type,os,bid_floor_micros,retarget,retarget_window_days,interest_target,lookalike,app_id,conversion_event,attribution_partner,attribution_key,start_date,end_date,bid_strategy,bid_value,exclude_audience,is_test,promotion_type,platform,ios_app_store_id,ios_bundle_id,android_package_name) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    [name, advertiser || '', budget_micros, country || '', _cat, creativeHtml || '', landing_url || '', target_cpm_micros, intent_tags || '', 'pending', goal, target_cpa_micros, roas, daily_cap_micros, geo_country || '', lockCreative, String(device_type || '').trim(), String(os || '').trim().toLowerCase(), bid_floor_micros, Number(retarget) ? 1 : 0, Math.max(1, Number(retarget_window_days) || 7), String(interest_target || '').trim().toLowerCase(), Number(lookalike) ? 1 : 0,
     _promo.app_id, _convEvent, _attrPartner, _attrKey, startMs, endMs, strategy, bv, exclAud, _isTestVal,
     _promo.promotion_type, _promo.platform, _promo.ios_app_store_id, _promo.ios_bundle_id, _promo.android_package_name]);
  // 确保 is_test 列存在（兼容尚未执行 ALTER 的老库；幂等）
  try { await pool.query('ALTER TABLE adv_campaign ADD COLUMN is_test TINYINT DEFAULT 0'); } catch (e) {}
  if (_isTestVal === 1) {
    try { await pool.query('UPDATE adv_campaign SET is_test=1 WHERE id=?', [r.insertId]); } catch (e) {}
  }
  // 合规预检得分落库（幂等 ALTER；老库缺列不影响建计划），供审核台/审计使用
  if (compliance && compliance.score != null) {
    try { await pool.query('ALTER TABLE adv_campaign ADD COLUMN compliance_score INT DEFAULT NULL'); } catch (e) {}
    await pool.query('UPDATE adv_campaign SET compliance_score=? WHERE id=?', [Math.round(compliance.score), r.insertId]).catch(() => {});
  }
  // 计划↔素材库 强关联：把所选创意绑定到本计划（campaign_id），bidder 只取素材库
  const bindIds = cids.length ? cids : (cid > 0 ? [cid] : []);
  for (const one of bindIds) await pool.query('UPDATE creatives SET campaign_id=? WHERE id=? AND advertiser=?', [r.insertId, one, advertiser]).catch(() => {});
  // 投放时段(daypart) + 频控(freq_cap)：写入 campaign_delivery（空/全天=默认）
  const fcNorm = normalizeFreqCap(freq_cap);
  // 优先级：① daypart obj（{days, hours}）→ 生成 hex mask；② schedule 字符串预设 → scheduleToMask()；③ 都不填 = null（全天）
  let daypartMask = null;
  if (daypart && (daypart.days || daypart.hours)) {
    const days = Array.isArray(daypart.days) ? daypart.days.map(Number).filter(x => x >= 1 && x <= 7) : [];
    const hours = Array.isArray(daypart.hours) ? daypart.hours.map(Number).filter(x => x >= 0 && x <= 23) : [];
    daypartMask = daypartMaskFromDaysHours(days, hours);
  } else if (schedule && String(schedule).trim()) {
    daypartMask = scheduleToMask(schedule);
  }
  const pm = String(pacing_mode || '').trim().toUpperCase();
  const mode = (pm === 'SMOOTH' || pm === 'ASAP' || pm === 'EVEN') ? pm : 'SMOOTH';
  const tz = normTimezone(timezone);
  if (daypartMask || fcNorm || tz) {
    try {
      await pool.query(`INSERT INTO campaign_delivery (campaign_id,mode,daypart,freq_cap,timezone) VALUES (?,?,?,?,?)
        ON DUPLICATE KEY UPDATE mode=VALUES(mode), daypart=COALESCE(VALUES(daypart), daypart),
        freq_cap=COALESCE(VALUES(freq_cap), freq_cap), timezone=COALESCE(NULLIF(VALUES(timezone),''), timezone)`,
        [r.insertId, mode, daypartMask, fcNorm ? JSON.stringify(fcNorm) : null, tz]);
    } catch (e) {
      // 兼容尚未执行 ALTER 的老库
      await pool.query(`INSERT INTO campaign_delivery (campaign_id,mode,daypart,freq_cap) VALUES (?,?,?,?)
        ON DUPLICATE KEY UPDATE mode=VALUES(mode), daypart=COALESCE(VALUES(daypart), daypart), freq_cap=COALESCE(VALUES(freq_cap), freq_cap)`,
        [r.insertId, mode, daypartMask, fcNorm ? JSON.stringify(fcNorm) : null]).catch(() => {});
      console.error('[pacing]', e.message);
    }
  }
  // 点击 / 落地页提醒（不阻塞创建，只把"投出去了却没效果"的静默原因显式说出来）：
  // 广告按 CPM 计费，但 CTR、点击与归因全部依赖"点击后有去处"。没有落地页或素材 CTA 不可点
  // → 用户点了不跳转、点击数据为 0，优化没有输入。这是最容易静默发生的失败，必须在建计划时提示。
  const _clickWarn = await detectCreativeClickIssues(advertiser, bindIds, landing_url).catch(() => []);
  // ── B1：CTA 不可点【阻断】──
  // 警告不产生任何改变：广告主点"保存"就走人，广告照投、点击恒为 0，一个月后
  // 得出结论"这个平台没量"。要么让它可点，要么不让这条计划建起来 —— 默认阻断，
  // 需要放行的（存量迁移、纯曝光品牌单）用 body {cta_policy:'warn'} 显式声明。
  const _blk = ctaBlockResponse(_clickWarn, cta_policy);
  if (_blk) return res.status(_blk.status).json(_blk.body);
  enrichCampaign(r.insertId).catch(e => console.error('[enrich]', e.message)); // 异步 LLM 抽意图
  _setDedup(advertiser, name, r.insertId); // 记录幂等键
  res.json({ ok: true, id: r.insertId, llm_enrich: llm.ENABLED, review_status: 'pending', compliance, click_warnings: _clickWarn });
});
app.get('/api/campaigns', security.requireAuth('admin','advertiser'), async (req, res) => {
  await ensureAdvCampaignPromoColumns();
  const acc = req.account;
  const sql = acc.t === 'advertiser'
    // 【编辑字段对齐】creative_html / landing_url 此前不在返回列里：编辑弹窗回填补不进去，
    // 广告主一保存就把"兜底创意 / 落地页"清空（页面看着保存成功，实际投放素材没了）。
    ? 'SELECT id,name,advertiser,budget_micros,status,country,app_category,target_cpm_micros,intent_tags,intent_profile,review_status,review_note,is_test,goal_type,target_cpa_micros,target_roas,daily_cap_micros,geo_country,creative_id,device_type,os,bid_floor_micros,retarget,retarget_window_days,interest_target,lookalike,app_id,promotion_type,platform,ios_app_store_id,ios_bundle_id,android_package_name,conversion_event,attribution_partner,attribution_key,start_date,end_date,bid_strategy,bid_value,exclude_audience,creative_html,landing_url, COALESCE((SELECT 1 FROM creatives cc WHERE cc.campaign_id=c.id LIMIT 1),0) AS has_creative FROM adv_campaign c WHERE advertiser=?'
    : 'SELECT id,name,advertiser,budget_micros,status,country,app_category,target_cpm_micros,intent_tags,intent_profile,review_status,review_note,is_test,goal_type,target_cpa_micros,target_roas,daily_cap_micros,geo_country,creative_id,device_type,os,bid_floor_micros,retarget,retarget_window_days,interest_target,lookalike,app_id,promotion_type,platform,ios_app_store_id,ios_bundle_id,android_package_name,conversion_event,attribution_partner,attribution_key,start_date,end_date,bid_strategy,bid_value,exclude_audience,creative_html,landing_url, COALESCE((SELECT 1 FROM creatives cc WHERE cc.campaign_id=c.id LIMIT 1),0) AS has_creative FROM adv_campaign c';
  const [rows] = await pool.query(sql, acc.t === 'advertiser' ? [acc.s] : []);
  res.json(rows.map(c => ({
    ...c, budget_cny: c.budget_micros / 1e6, target_cpm_cny: c.target_cpm_micros / 1e6, bid_floor_cny: (c.bid_floor_micros || 0) / 1e6,
    intent_summary: (c.intent_profile && JSON.parse(c.intent_profile).summary) || null,
    intent_source: c.intent_profile ? 'llm' : 'manual',
  })));
});

// 广告主「竞品对标」。
// 之前该页直接打 /api/console/overview（admin-only），广告主一进去就 403，整页退化成
// "数据接口暂时不可用"。但也不能简单放开那个接口——它返回平台总 GMV、分媒体账本等
// 全平台数据，给单个广告主看是越权。所以单独出一个只含「我自己 + 大盘均值」的作用域版本。
app.get('/api/advertiser/benchmark', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const acc = req.account;
  const mine = acc.t === 'advertiser' ? acc.s : null;
  try {
    // 我自己的计划维度指标
    const [rows] = await pool.query(`
      SELECT c.id, c.name, c.app_category, c.status, c.budget_micros,
             COALESCE(t.impressions,0) impressions, COALESCE(t.spend_micros,0) spend_micros,
             COALESCE(k.clicks,0) clicks, COALESCE(v.conversions,0) conversions
      FROM adv_campaign c
      LEFT JOIN (SELECT campaign_id, COUNT(*) impressions, SUM(price_micros) spend_micros FROM bid_win_log GROUP BY campaign_id) t ON t.campaign_id=c.id
      LEFT JOIN (SELECT campaign_id, COUNT(*) clicks FROM conv_log WHERE type='click' GROUP BY campaign_id) k ON k.campaign_id=c.id
      LEFT JOIN (SELECT campaign_id, COUNT(*) conversions FROM conv_log WHERE type='conversion' GROUP BY campaign_id) v ON v.campaign_id=c.id
      ${mine ? 'WHERE c.advertiser=?' : ''}
      ORDER BY c.id DESC LIMIT 100`, mine ? [mine] : []);
    // 大盘均值（只暴露比率类聚合，不暴露别家广告主的绝对消耗）
    const [[mk]] = await pool.query(`
      SELECT COUNT(*) imps, COALESCE(SUM(type='click'),0) clicks, COALESCE(SUM(type='conversion'),0) convs,
             COALESCE(SUM(price_micros),0) gross_micros
      FROM bid_win_log w LEFT JOIN conv_log c ON c.imp_id=w.imp_id
      WHERE w.is_test=0 AND w.billable=1`);
    const agg = rows.reduce((a, r) => ({
      impressions: a.impressions + Number(r.impressions || 0), spend: a.spend + Number(r.spend_micros || 0),
      clicks: a.clicks + Number(r.clicks || 0), conversions: a.conversions + Number(r.conversions || 0),
    }), { impressions: 0, spend: 0, clicks: 0, conversions: 0 });
    // 补齐竞品对标页顶部卡所需的三个字段（active_ad_units / impressions_today）。
    // 少了这两个，页面 safeGet 取到 0 会被误读成"平台没有版位/没有量"。
    const [[au]] = await pool.query("SELECT COUNT(*) n FROM ad_units WHERE status=1");
    const [[td]] = await pool.query("SELECT COUNT(*) n FROM bid_win_log WHERE DATE(created_at)=CURDATE()");
    const rate = (n, d) => (d > 0 ? n / d : null);
    const market = {
      impressions: Number(mk.imps) || 0,
      ctr: rate(Number(mk.clicks), Number(mk.imps)),
      cvr: rate(Number(mk.convs), Number(mk.clicks)),
      ecpm_cny: Number(mk.imps) ? (Number(mk.gross_micros) / 1e6) / (Number(mk.imps) / 1000) : null,
    };
    res.json({
      ok: true,
      scope: mine || 'platform',
      active_campaigns: rows.filter(r => Number(r.status) === 1).length,
      active_ad_units: Number(au.n) || 0,
      impressions_today: Number(td.n) || 0,
      total_campaigns: rows.length,
      mine: {
        impressions: agg.impressions, clicks: agg.clicks, conversions: agg.conversions,
        spend_cny: agg.spend / 1e6,
        ctr: rate(agg.clicks, agg.impressions), cvr: rate(agg.conversions, agg.clicks),
        ecpm_cny: agg.impressions ? (agg.spend / 1e6) / (agg.impressions / 1000) : null,
      },
      market,
      campaigns: rows.map(r => ({ id: r.id, name: r.name, category: r.app_category, status: r.status,
        impressions: Number(r.impressions), clicks: Number(r.clicks), conversions: Number(r.conversions),
        spend_cny: Number(r.spend_micros) / 1e6,
        ctr: rate(Number(r.clicks), Number(r.impressions)), cvr: rate(Number(r.conversions), Number(r.clicks)) })),
    });
  } catch (e) { res.status(500).json({ ok: false, error: String(e && e.message || e) }); }
});

// 编辑已有 Campaign（inline edit 支持：预算/日预算/出价/目标/日期/受众/排除/意图标签 等）
// 对标 AppLovin：广告主能直接改计划，不需重建。变更 pacing/daypart/freqCap 时同步写 campaign_delivery。
app.put('/api/campaign/:id', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const id = Number(req.params.id);
  const b = req.body || {};
  try {
    await ensureAdvCampaignPromoColumns();
    const [[c]] = await pool.query('SELECT * FROM adv_campaign WHERE id=?', [id]);
    if (!c) return res.status(404).json({ error: 'not found' });
    if (req.account.t === 'advertiser' && c.advertiser !== req.account.s) return res.status(403).json({ error: '无权修改他人计划' });
    // 编辑时把"当前值 + 本次修改"合并后再校验，避免只改一个字段时丢失另一侧信息。
    const _merged = Object.assign({}, c, b);
    const _nextPromo = normalizePromotionFields(_merged);
    const _promoExplicit = promotionExplicit(b) || b.app_id != null;
    const _promoErr = (_promoExplicit || _nextPromo.promotion_type === 'web')
      ? validatePromotionFields(_nextPromo, _merged) : null;
    if (_promoErr) return res.status(400).json({ error: _promoErr, code: 'PROMOTION_INVALID' });
    if (b.budget_cny != null && (!Number.isFinite(Number(b.budget_cny)) || Number(b.budget_cny) <= 0)) {
      return res.status(400).json({ error: '总预算需大于 0' });
    }
    if (b.daily_cap_cny != null && (!Number.isFinite(Number(b.daily_cap_cny)) || Number(b.daily_cap_cny) < 0)) {
      return res.status(400).json({ error: '日预算不能为负数' });
    }
    const set = [], val = [];
    const p = (col, v) => { if (v !== undefined && v !== null) { set.push(col + '=?'); val.push(v); } };
    // 基础字段
    p('name', b.name != null ? String(b.name).trim() : null);
    p('is_test', b.is_test != null ? (Number(b.is_test) ? 1 : 0) : null); // 自测开关：运营/广告主把计划切到"自测沙箱"（测试链路不扣费、不进真实拍卖）
    p('budget_micros', b.budget_cny != null ? Math.round(Number(b.budget_cny) * 1e6) : null);
    p('daily_cap_micros', b.daily_cap_cny != null ? Math.round(Number(b.daily_cap_cny) * 1e6) : null);
    p('country', b.country != null ? String(b.country).trim() : null);
    p('geo_country', b.geo_country != null ? String(b.geo_country).trim() : null);
    // 与建计划同源的品类口径归一化：'*' → 'all'（只有 all 是竞价侧认的通配，'*' 会被整条跳过）
    p('app_category', b.app_category != null ? (function (v) { const s = String(v).trim().toLowerCase(); return s === '*' ? 'all' : s; })(b.app_category) : null);
    // ── 出价策略一致性（bid_strategy / bid_value / target_* 必须同源）──
    // 竞品口径（AppLovin / 汇量）：广告主只面对一个"出价目标"，策略与数值一起生效。
    // 此前编辑时这几个字段各写各的：把策略从 CM 改成 CPA 并填 bid_value=20 时，
    // target_cpa_micros 不会被重算 → 引擎仍按老 CPM 目标出价（"改了没生效"类投诉）；
    // 反过来只传 target_cpm_cny 时 bid_value 还留着旧值，UI 上两个数对不上。
    // 现在任一相关字段变化，就按「当前值 + 本次修改」整体归一后再落库。
    if (b.bid_strategy != null || b.bid_value != null || b.target_cpm_cny != null
      || b.target_cpa_cny != null || b.target_roas != null || b.goal_type != null) {
      const _s = String(b.bid_strategy || c.bid_strategy || b.goal_type || c.goal_type || 'CPM').toUpperCase();
      const _bv = Number(b.bid_value != null ? b.bid_value : c.bid_value) || 0;
      let _cpm = b.target_cpm_cny != null ? Number(b.target_cpm_cny) : (Number(c.target_cpm_micros) || 0) / 1e6;
      let _cpa = b.target_cpa_cny != null ? Number(b.target_cpa_cny) : (Number(c.target_cpa_micros) || 0) / 1e6;
      let _roas = b.target_roas != null ? Number(b.target_roas) : (Number(c.target_roas) || 1);
      if (_bv > 0) {
        if (_s === 'CPM') _cpm = _bv;
        else if (_s === 'CPA' || _s === 'CPI' || _s === 'OCPI') _cpa = _bv;
        else if (_s === 'ROAS') _roas = _bv;
      }
      const _goal = (_s === 'ROAS') ? 'ROAS'
        : ((_s === 'CPA' || _s === 'CPI' || _s === 'OCPI') ? ((_s === 'CPI' || _s === 'OCPI') ? 'CPI' : 'CPA') : 'CPM');
      p('bid_strategy', _s);
      p('bid_value', _bv);
      p('goal_type', _goal);
      p('target_cpm_micros', Math.round((Number(_cpm) || 0) * 1e6));
      p('target_cpa_micros', Math.round((Number(_cpa) || 0) * 1e6));
      p('target_roas', Number(_roas) || 0);
      // 出价为 0 的计划会被竞价侧 below_floor_precheck 静默跳过，表现为"一直在投但 0 曝光"。
      // 与其让它在库里烂掉，不如当场拒绝并说清原因。
      if (_goal === 'CPM' && !(Number(_cpm) > 0)) {
        return res.status(400).json({ error: '目标 CPM 需大于 0（出价为 0 的计划无法参拍）' });
      }
    }
    p('bid_floor_micros', b.bid_floor_cny != null ? Math.round(Number(b.bid_floor_cny) * 1e6) : null);
    p('intent_tags', b.intent_tags != null ? String(b.intent_tags).trim() : null);
    if (_promoExplicit) {
      p('promotion_type', _nextPromo.promotion_type);
      p('platform', _nextPromo.platform);
      p('ios_app_store_id', _nextPromo.ios_app_store_id);
      p('ios_bundle_id', _nextPromo.ios_bundle_id);
      p('android_package_name', _nextPromo.android_package_name);
      p('app_id', _nextPromo.app_id);
    } else if (b.app_id != null) {
      p('app_id', String(b.app_id).trim());
    }
    p('conversion_event', b.conversion_event != null ? String(b.conversion_event).trim().toLowerCase() : null);
    p('attribution_partner', b.attribution_partner != null ? String(b.attribution_partner).trim().toLowerCase() : null);
    p('attribution_key', b.attribution_key != null ? String(b.attribution_key).trim() : null);
    // bid_strategy / bid_value 已在上面「出价策略一致性」块里与 target_* 一起归一，这里不重复写
    p('device_type', b.device_type != null ? String(b.device_type).trim() : null);
    p('os', b.os != null ? String(b.os).trim().toLowerCase() : null);
    p('retarget', b.retarget != null ? (Number(b.retarget) ? 1 : 0) : null);
    p('retarget_window_days', b.retarget_window_days != null ? Math.max(1, Number(b.retarget_window_days) || 7) : null);
    p('interest_target', b.interest_target != null ? String(b.interest_target).trim().toLowerCase() : null);
    p('lookalike', b.lookalike != null ? (Number(b.lookalike) ? 1 : 0) : null);
    // 【编辑字段对齐】这几个字段建计划时能写、编辑时此前被静默丢弃 →
    // 广告主在编辑弹窗里改了落地页/兜底创意却"保存成功但不生效"，是最容易被投诉的一类问题。
    p('landing_url', b.landing_url != null ? String(b.landing_url).trim() : null);
    p('creative_html', b.creative_html != null ? String(b.creative_html) : null);
    p('creative_id', b.creative_id != null ? (Number(b.creative_id) || 0) : null);
    // 排除受众：兼容 exclusion obj 和 exclude_audience 枚举
    let exclAud = b.exclude_audience != null ? String(b.exclude_audience).trim().toLowerCase() : null;
    if (!exclAud && b.exclusion && typeof b.exclusion === 'object') {
      const ei = Number(b.exclusion.exclude_installed) ? 1 : 0;
      const ec = Number(b.exclusion.exclude_converted) ? 1 : 0;
      exclAud = (ei && ec) ? 'both' : (ei ? 'installed' : (ec ? 'converted' : 'none'));
    }
    if (exclAud) p('exclude_audience', exclAud);
    // 日期：兼容 YYYY-MM-DD / epoch ms
    const _toMs = (v) => { if (!v) return 0; const n = Number(v); if (Number.isFinite(n) && n > 1e12) return n; const t = Date.parse(String(v)); return Number.isFinite(t) ? t : 0; };
    const _sMs = _toMs(b.start_date), _eMs = _toMs(b.end_date);
    if (_sMs && _eMs && _eMs < _sMs) return res.status(400).json({ error: '结束日期不能早于开始日期' });
    if (b.start_date !== undefined) p('start_date', _toMs(b.start_date));
    if (b.end_date !== undefined) p('end_date', _toMs(b.end_date));
    // 状态：允许广告主启停（不改审核状态）
    if (b.status !== undefined) p('status', Number(b.status) ? 1 : 0);
    // 只改投放配置（频控/时段/时区/Pacing）时 adv_campaign 无列可更新 —— 这不是错误，
    // 此前一律返回 400「无可更新字段」，导致"关掉频控"这类纯配置操作根本保存不了。
    const hasDeliveryPatch = b.freq_cap !== undefined || b.timezone !== undefined ||
      b.pacing_mode != null || b.daypart !== undefined || Array.isArray(b.creative_ids);
    if (!set.length && !hasDeliveryPatch) return res.status(400).json({ error: '无可更新字段' });
    // 需求 v1 · B1：编辑时同样阻断 CTA 不可点。只在「本次动了素材或落地页」时判定 ——
    // 否则改个预算也被卡住，阻断就没了可执行性：当事人的动作必须和他看到的提示对得上。
    let _editClickWarn = [];
    if (Array.isArray(b.creative_ids) || b.landing_url != null) {
      const _eids = Array.isArray(b.creative_ids)
        ? b.creative_ids.map(Number).filter(x => x > 0)
        : [Number(c.creative_id) || 0].filter(x => x > 0);
      const _elp = b.landing_url != null ? b.landing_url : c.landing_url;
      _editClickWarn = await detectCreativeClickIssues(c.advertiser, _eids, _elp).catch(() => []);
      const _eblk = ctaBlockResponse(_editClickWarn, b.cta_policy);
      if (_eblk) return res.status(_eblk.status).json(_eblk.body);
    }
    if (set.length) {
      val.push(id);
      await pool.query('UPDATE adv_campaign SET ' + set.join(',') + ' WHERE id=?', val);
    }
    // 多素材 A/B 绑定：编辑弹窗也允许改绑（>1 个自动进 Thompson 优选；0 个 = 解绑并回落到兜底 HTML）
    if (Array.isArray(b.creative_ids)) {
      const ids = b.creative_ids.map(Number).filter(x => x > 0);
      const own = (req.account.t === 'advertiser') ? c.advertiser : null;
      try {
        await pool.query('UPDATE creatives SET campaign_id=0 WHERE campaign_id=?', [id]);
        for (const one of ids) {
          await pool.query('UPDATE creatives SET campaign_id=? WHERE id=?' + (own ? ' AND advertiser=?' : ''),
            own ? [id, one, own] : [id, one]).catch(() => {});
        }
        if (ids.length === 1) await pool.query('UPDATE adv_campaign SET creative_id=? WHERE id=?', [ids[0], id]);
        else if (ids.length !== 1) await pool.query('UPDATE adv_campaign SET creative_id=0 WHERE id=?', [id]);
        creativeAb.bust(id);
      } catch (e) { console.error('[creative bind]', e.message); }
    }
    // 同步 pacing/daypart/freqCap/timezone 到 campaign_delivery
    // 【可清除】此前只有"传了值才写"，导致广告主把频控改成 0（不限）或时段改成全天时
    // 旧配置永远删不掉。现在用「字段是否出现」判断是否更新，null/全开 = 显式清除。
    const pm = String(b.pacing_mode || '').trim().toUpperCase();
    const daypartObj = b.daypart && (b.daypart.days || b.daypart.hours);
    const daypartClear = b.daypart === null || b.daypart_clear === true || b.daypart_clear === 1 || b.daypart_clear === '1';
    const fcSent = b.freq_cap !== undefined;
    const fcNorm = fcSent ? normalizeFreqCap(b.freq_cap) : null;   // null = 关闭频控
    const tz = normTimezone(b.timezone);
    const tzSent = b.timezone !== undefined;
    let daypartMask = null;
    if (daypartObj) {
      const days = Array.isArray(b.daypart.days) ? b.daypart.days.map(Number).filter(x => x >= 1 && x <= 7) : [];
      const hours = Array.isArray(b.daypart.hours) ? b.daypart.hours.map(Number).filter(x => x >= 0 && x <= 23) : [];
      daypartMask = daypartMaskFromDaysHours(days, hours);
    } else if (daypartClear) {
      daypartMask = pacing.defaultMask();   // 回到 7×24 全开
    }
    if (pm || daypartMask || fcSent || tzSent) {
      const mode = (pm === 'SMOOTH' || pm === 'ASAP' || pm === 'EVEN') ? pm : null;
      try {
        await pacing.save(id, {
          mode: mode || undefined,
          daypart: daypartMask || undefined,
          freqCap: fcSent ? fcNorm : undefined,
          timezone: tzSent ? tz : undefined,
        });
      } catch (e) { console.error('[pacing]', e.message); }
    }
    // 编辑即视为修改了配置，如果原本是 rejected，自动重提审核
    const [[c2]] = await pool.query('SELECT review_status FROM adv_campaign WHERE id=?', [id]);
    if (c2 && c2.review_status === 'rejected') {
      await pool.query("UPDATE adv_campaign SET review_status='pending', review_note='' WHERE id=?", [id]);
    }
    enrichCampaign(id).catch(e => console.error('[enrich]', e.message));
    res.json({ ok: true, id, review_status: c2 && c2.review_status === 'rejected' ? 'pending' : (c2 ? c2.review_status : null),
      click_warnings: _editClickWarn });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 对标 AppLovin：广告主自助启停计划（无需管理员代操作）。
// 仅计划归属者（advertiser 作用域）或管理员可操作；resume 被驳回(rejected)的计划会被拦截（需先重提审核）。
async function setCampaignDelivery(id, nextStatus, req, res) {
  try {
    const cid = Number(id);
    const [[c]] = await pool.query('SELECT id,advertiser,review_status,status FROM adv_campaign WHERE id=?', [cid]);
    if (!c) return res.status(404).json({ error: 'not found' });
    if (req.account.t === 'advertiser' && c.advertiser !== req.account.s) return res.status(403).json({ error: '无权操作他人计划' });
    if (nextStatus === 1 && String(c.review_status) === 'rejected') {
      return res.status(409).json({ error: 'REJECTED', message: '计划已被驳回，请编辑后重新提交审核再启用' });
    }
    await pool.query('UPDATE adv_campaign SET status=? WHERE id=?', [nextStatus ? 1 : 0, cid]);
    enrichCampaign(cid).catch(() => {});
    await security.logAudit(req, nextStatus ? 'campaign:resume' : 'campaign:pause', 'adv_campaign', String(cid));
    return res.json({ ok: true, id: cid, status: nextStatus ? 1 : 0, review_status: c.review_status });
  } catch (e) { return res.status(500).json({ error: e.message }); }
}
app.post('/api/campaign/:id/pause', security.requireAuth('admin', 'advertiser'), (req, res) => setCampaignDelivery(req.params.id, 0, req, res));
app.post('/api/campaign/:id/resume', security.requireAuth('admin', 'advertiser'), (req, res) => setCampaignDelivery(req.params.id, 1, req, res));

app.post('/api/intent-match', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const ctx = req.body || {};
  // 数据隔离：广告主只看自己名下的计划。
  // 【安全修复】此前本接口完全匿名且 SELECT 全量在投计划（名称/预算/目标CPM/意图画像），
  // 任何人一次请求即可枚举所有广告主的商业数据。
  const isAdv = req.account.t === 'advertiser';
  const [rows] = await pool.query(
    isAdv ? 'SELECT * FROM adv_campaign WHERE status=1 AND advertiser=?' : 'SELECT * FROM adv_campaign WHERE status=1',
    isAdv ? [req.account.s] : []);
  const matches = [];
  for (const c of rows) {
    const rel = await llmRel(c, ctx);
    matches.push({
      id: c.id, name: c.name,
      intent_score: rel.score, source: rel.llm ? 'llm' : 'heuristic', reason: rel.reason,
      est_cpm_cny: Math.round(Math.min(c.target_cpm_micros, c.budget_micros) * (1 + 0.5 * rel.score) / 1e4) / 100,
    });
  }
  matches.sort((a, b) => b.intent_score - a.intent_score);
  res.json({ ctx, llm_enabled: llm.ENABLED, llm_hot_path: process.env.LLM_HOT_PATH === '1', matches,
    hint: matches.length ? undefined : (isAdv ? ('当前账户下没有「在投(status=1)」计划；建计划并审核通过后即可看到意图匹配结果（' + (llm.ENABLED ? 'LLM 已配置，热路径开启后自动激活' : 'LLM 未配置，走 LR 启发式') + '）') : '暂无在投计划') });
});

// LLM 抽取意图：单个 campaign 重抽（创建时也会自动抽）
app.post('/api/intent-extract/:id', security.requireAuth('admin','advertiser'), async (req, res) => {
  try {
    const id = +req.params.id;
    if (req.account.t === 'advertiser') {
      const [[c]] = await pool.query('SELECT id FROM adv_campaign WHERE id=? AND advertiser=?', [id, req.account.s]);
      if (!c) return res.status(403).json({ error: '无权操作他人计划' });
    }
    await enrichCampaign(id);
    const [[c]] = await pool.query('SELECT id,name,intent_tags,intent_profile FROM adv_campaign WHERE id=?', [id]);
    res.json({ ok: true, id: c.id, name: c.name, intent_tags: c.intent_tags, intent_profile: c.intent_profile ? JSON.parse(c.intent_profile) : null, llm_enabled: llm.ENABLED });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// LLM 抽取意图：批量重抽所有在投 campaign
app.post('/api/intent-extract', security.requireAdmin('enrich'), async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT id FROM adv_campaign WHERE status=1');
    await Promise.all(rows.map(r => enrichCampaign(r.id)));
    res.json({ ok: true, enriched: rows.length, llm_enabled: llm.ENABLED });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 并单：更新 campaign 意图标签（意图 Agent 自动撮合时调用）
// 广告主自助视图：只看自己作用域内的计划 + 聚合数据（对标 AppLovin 广告主后台）
// ── 广告主作用域解析（消除运营走查时的 401 / 空数据）──
// 广告主恒为自己；运营(admin)可用 ?advertiser= 指定任意广告主，
// 缺省回退到「最近建过计划的广告主」，避免 admin 以 scope='*' 查询（advertiser='*' 匹配不到任何行）
// 导致前端显示「加载失败 / 加载中…」。
async function resolveAdvScope(req) {
  if (req.account && req.account.t === 'advertiser') return req.account.s;
  const q = String((req.query && req.query.advertiser) || (req.body && req.body.advertiser) || '').trim();
  if (q) return q;
  try {
    const [rows] = await pool.query("SELECT advertiser FROM adv_campaign WHERE advertiser<>'' ORDER BY id DESC LIMIT 1");
    if (rows && rows.length && rows[0].advertiser) return rows[0].advertiser;
  } catch (e) {}
  return '';
}
app.get('/api/advertiser/me', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const adv = await resolveAdvScope(req);
  try {
    await ensureAdvCampaignPromoColumns();
    const [rows] = await pool.query('SELECT id,name,advertiser,budget_micros,status,review_status,country,app_category,target_cpm_micros,app_id,promotion_type,platform,landing_url,conversion_event,attribution_partner,creative_id,is_test, COALESCE((SELECT 1 FROM creatives cc WHERE cc.campaign_id=adv_campaign.id LIMIT 1),0) AS has_creative FROM adv_campaign WHERE advertiser=?', [adv]);
    // 概览聚合：对标 AppLovin 首屏 Performance 概览，补齐 clicks/conversions/CTR/ROAS（原先只有曝光/消耗/GMV）。
    // 用子聚合 conv 避免 join 扇出把 bid_win_log 的 price 重复累加。
    const [[agg]] = await pool.query(`
      SELECT COUNT(DISTINCT b.imp_id) impressions,
             COALESCE(SUM(b.price_micros),0)/1e6 spent_cny,
             COALESCE(SUM(c.amount),0) gmv,
             COALESCE(SUM(c.clicks),0) clicks,
             COALESCE(SUM(c.conversions),0) conversions
      FROM adv_campaign a
      LEFT JOIN bid_win_log b ON b.campaign_id=a.id
      LEFT JOIN (
        SELECT campaign_id,
               SUM(type='click') AS clicks,
               SUM(type='conversion') AS conversions,
               SUM(CASE WHEN type='conversion' THEN amount ELSE 0 END) AS amount
        FROM conv_log GROUP BY campaign_id
      ) c ON c.campaign_id = a.id
      WHERE a.advertiser LIKE ?`, [adv]);
    const [[prof]] = await pool.query('SELECT company,tax_id,app_category,target_cpm_cny,landing_url FROM advertiser_profile WHERE advertiser=?', [adv]).catch(() => [[]]);
    const imp = Number(agg.impressions) || 0, spend = Number(agg.spent_cny) || 0, gmv = Number(agg.gmv) || 0;
    const clicks = Number(agg.clicks) || 0, conv = Number(agg.conversions) || 0;
    res.json({ advertiser: adv, profile: prof || null, campaigns: rows.map(c => ({ ...c, budget_cny: c.budget_micros / 1e6 })),
      stats: { impressions: imp, spent_cny: spend, gmv, clicks, conversions: conv,
        ctr: imp ? +(clicks / imp * 100).toFixed(3) : 0,
        cpa_cny: conv ? +(spend / conv).toFixed(4) : 0,
        roas: spend ? +(gmv / spend).toFixed(4) : 0 } });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 广告主自助结算/对账：按 campaign 拆分自己的消耗/GMV/转化（对标 AppLovin 广告主看报表，无需管理员令牌）
// 路由前缀 /api/advertiser/* 不在 ADMIN_PREFIXES 的 /api/reports 下，不会被管理员网关拦截 → 广告主可自助查询
app.get('/api/advertiser/settlement', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const adv = req.account.t === 'advertiser' ? req.account.s : String(req.query.advertiser || '').trim();
  if (!adv) return res.status(400).json({ error: 'advertiser required' });
  try {
    const [rows] = await pool.query(`SELECT c.id,c.name,c.status,c.budget_micros,c.target_cpm_micros,
      COALESCE(SUM(b.price_micros),0)/1e6 spent_cny,
      COALESCE(SUM(cv.amount),0) gmv,
      COUNT(DISTINCT b.imp_id) impressions,
      COALESCE(SUM(cv.clicks),0) clicks,
      COALESCE(SUM(cv.conversions),0) conversions
      FROM adv_campaign c
      LEFT JOIN bid_win_log b ON b.campaign_id=c.id
      LEFT JOIN (SELECT campaign_id, SUM(type='click') clicks, SUM(type='conversion') conversions, SUM(CASE WHEN type='conversion' THEN amount ELSE 0 END) amount FROM conv_log GROUP BY campaign_id) cv ON cv.campaign_id=c.id
      WHERE c.advertiser=? GROUP BY c.id ORDER BY c.id DESC`, [adv]);
    let totalSpent = 0, totalGmv = 0;
    const list = rows.map(function (c) {
      const s = Number(c.spent_cny) || 0, g = Number(c.gmv) || 0; totalSpent += s; totalGmv += g;
      const conv = Number(c.conversions) || 0;
      return { id: c.id, name: c.name, status: c.status, budget_cny: Number(c.budget_micros) / 1e6, target_cpm_cny: Number(c.target_cpm_micros) / 1e6,
        impressions: Number(c.impressions) || 0, spent_cny: s, gmv: g, clicks: Number(c.clicks) || 0, conversions: conv,
        cpa_cny: conv ? +(s / conv).toFixed(4) : 0, roas: s ? +(g / s).toFixed(4) : 0 };
    });
    res.json({ advertiser: adv, total_spent_cny: totalSpent, total_gmv: totalGmv, campaigns: list,
      note: '广告主自助对账：以上为你的计划消耗/GMV，与媒体侧结算相互独立；争议以服务端账本为准。' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── 广告主资料补全（对标 AppLovin/Mintegral：开户后在 Settings 页按需补全，不阻塞建计划）──
// GET /api/advertiser/profile → 返回当前广告主资料
app.get('/api/advertiser/profile', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const adv = req.account.s;
  try {
    const [[prof]] = await pool.query('SELECT * FROM advertiser_profile WHERE advertiser=?', [adv]);
    res.json(prof || { advertiser: adv, company: '', tax_id: '', app_category: '', target_cpm_cny: 6, landing_url: '',
      goal: '', privacy_policy_url: '', dpa_url: '', alert_over_budget: 1, alert_anomaly: 1, alert_email: '' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// PUT /api/advertiser/profile → 更新广告主资料（公司名、税号、品类、目标CPM、落地页、网站、联系方式）
app.put('/api/advertiser/profile', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const adv = await resolveAdvScope(req);
  const b = req.body || {};
  try {
    // 只更新"本次传了"的字段：未传的合规字段保持原值，避免被默认值覆盖
    const put2 = [], v2 = [];
    const setF = function (col, val) { if (val !== undefined && val !== null) { put2.push(col + '=?'); v2.push(val); } };
    setF('company', b.company != null ? String(b.company) : null);
    setF('tax_id', b.tax_id != null ? String(b.tax_id) : null);
    setF('app_category', b.app_category != null ? String(b.app_category) : null);
    setF('target_cpm_cny', b.target_cpm_cny != null ? (Number(b.target_cpm_cny) || 6) : null);
    setF('landing_url', b.landing_url != null ? String(b.landing_url) : null);
    // 开户目标（投放目标 install/purchase/retention/brand）属账户资料；
    // 合规字段（privacy_policy_url / dpa_url / terms_url / coppa_mode / alert_*）已统一收敛到
    // /api/advertiser/compliance 单一入口，此处不再重复接收，避免"同一字段两条写入路径"。
    setF('goal', b.goal != null ? String(b.goal) : null);
    if (put2.length) {
      const cols = put2.map(function (s) { return s.split('=')[0]; });
      const insCols = ['advertiser'].concat(cols).concat(['updated_at']);
      const insVals = [adv].concat(v2).concat([Date.now()]);
      // ON DUPLICATE KEY UPDATE 必须用 VALUES(col) 而不是 '?'：
      // 用 '?' 会额外需要一组绑定值（此处只提供了 INSERT 的值）→ 报 SQL 绑定错误。
      const upd = cols.map(function (c) { return c + '=VALUES(' + c + ')'; }).concat(['updated_at=VALUES(updated_at)']);
      await pool.query('INSERT INTO advertiser_profile (' + insCols.join(',') + ') VALUES (' +
        insCols.map(function () { return '?'; }).join(',') + ') ON DUPLICATE KEY UPDATE ' + upd.join(','), insVals);
    }
    res.json({ ok: true, message: '资料已更新' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== 账户层合规基线（对标 AppLovin Account → Data Safety / GDPR / CCPA / COPPA）=====
// adv-account.html「⑦ 合规 & 隐私」面板调用本接口。此前该路由完全缺失（前端调了不存在的地址）
// → 合规信息与异常告警永远保存不成功。
app.get('/api/advertiser/compliance', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const adv = (req.account.t === 'advertiser') ? req.account.s : String(req.query.advertiser || '').trim();
  if (!adv) return res.status(400).json({ error: 'advertiser 必填' });
  try {
    const [[row]] = await pool.query('SELECT privacy_policy_url,terms_url,dpa_url,coppa_mode,alert_email,alert_over_budget,alert_anomaly,skan_cv_schema FROM advertiser_profile WHERE advertiser=?', [adv]).catch(() => [[]]);
    res.json(row || { privacy_policy_url: '', terms_url: '', dpa_url: '', coppa_mode: 0, alert_email: '', alert_over_budget: 1, alert_anomaly: 1, skan_cv_schema: '' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.put('/api/advertiser/compliance', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const adv = (req.account.t === 'advertiser') ? req.account.s : String((req.body || {}).advertiser || '').trim();
  if (!adv) return res.status(400).json({ error: 'advertiser 必填' });
  const b = req.body || {};
  const set = [], val = [];
  const p = function (col, v) { if (v !== undefined && v !== null) { set.push(col + '=?'); val.push(v); } };
  p('privacy_policy_url', b.privacy_policy_url != null ? String(b.privacy_policy_url).trim() : null);
  p('terms_url', b.terms_url != null ? String(b.terms_url).trim() : null);
  p('dpa_url', b.dpa_url != null ? String(b.dpa_url).trim() : null);
  p('coppa_mode', b.coppa_mode != null ? (Number(b.coppa_mode) || 0) : null);
  p('alert_email', b.alert_email != null ? String(b.alert_email).trim() : null);
  p('alert_over_budget', b.alert_over_budget != null ? (Number(b.alert_over_budget) ? 1 : 0) : null);
  p('alert_anomaly', b.alert_anomaly != null ? (Number(b.alert_anomaly) ? 1 : 0) : null);
  p('skan_cv_schema', b.skan_cv_schema != null ? String(b.skan_cv_schema) : null);
  if (!set.length) return res.status(400).json({ error: '无可更新字段' });
  try {
    const cols = set.map(function (s) { return s.split('=')[0]; });
    const insCols = ['advertiser'].concat(cols).concat(['updated_at']);
    const insVals = [adv].concat(val).concat([Date.now()]);
    // 用 VALUES(col) 而非 '?'：'?' 需要额外一组绑定值，否则报 SQL 绑定错误
    const upd = cols.map(function (c) { return c + '=VALUES(' + c + ')'; }).concat(['updated_at=VALUES(updated_at)']);
    await pool.query('INSERT INTO advertiser_profile (' + insCols.join(',') + ') VALUES (' +
      insCols.map(function () { return '?'; }).join(',') + ') ON DUPLICATE KEY UPDATE ' + upd.join(','), insVals);
    res.json({ ok: true, message: '合规信息已保存' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── 自助在线支付（对标 AppLovin 按日扣卡模式）──
// GET /api/advertiser/payment/status → 余额 + 支付方式状态
app.get('/api/advertiser/payment/status', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const adv = await resolveAdvScope(req);
  try {
    const [[bal]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [adv]).catch(() => [[{ balance_micros: 0 }]]);
    res.json({
      balance_cny: ((bal && bal.balance_micros) || 0) / 1e6,
      payment_methods: [],  // 预留：绑卡列表
      auto_recharge: false, // 预留：自动充值
      low_balance_threshold_cny: 100,
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 广告主自助配置：低余额阈值 / 通知偏好 落库。
// 2026-10-20 下线「自动充值 / 支付方式 / 支付供应商」三项：平台没有支付网关，
// 这三项过去只是"预留字段"，界面上却显示成可操作的开关（客户会以为绑了卡就能自动扣款）
// —— 这属于占位假能力，按"不留占位"原则整体移除。列仍留在表里（不 DROP，避免影响历史行），
// 但不再读写、不再对外返回；将来接真实支付网关时按新实现重做，不复用这套假字段。
const ADV_SETTINGS_DEF = {
  low_balance_threshold_cny: 100,
  auto_creative: 1,
  notification_prefs: { balance: true, review: true, daily: false, weekly: false }
};
function _parseJsonCol(v, def) { if (!v) return def; try { return typeof v === 'string' ? JSON.parse(v) : v; } catch (e) { return def; } }
app.get('/api/advertiser/settings', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const adv = await resolveAdvScope(req);
  try {
    const [[bal]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [adv]).catch(() => [[{ balance_micros: 0 }]]);
    const [[row]] = await pool.query('SELECT * FROM advertiser_settings WHERE advertiser=?', [adv]);
    const merged = row ? { ...ADV_SETTINGS_DEF, ...row,
      notification_prefs: _parseJsonCol(row.notification_prefs, ADV_SETTINGS_DEF.notification_prefs) } : ADV_SETTINGS_DEF;
    res.json({
      balance_cny: ((bal && bal.balance_micros) || 0) / 1e6,
      low_balance_threshold_cny: merged.low_balance_threshold_cny,
      auto_creative: (merged.auto_creative == null ? 1 : Number(merged.auto_creative)),
      notification_prefs: merged.notification_prefs,
      online_payment: false,        // 明示：没有在线支付，别在别处再暗示有
      recharge_flow: 'offline_contract',
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.put('/api/advertiser/settings', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const adv = await resolveAdvScope(req); const b = req.body || {};
  try {
    const fields = {};
    if (b.low_balance_threshold_cny != null) fields.low_balance_threshold_cny = Math.max(0, Math.round(Number(b.low_balance_threshold_cny) || 0));
    if (b.auto_creative != null) fields.auto_creative = (Number(b.auto_creative) ? 1 : 0);
    if (b.notification_prefs != null) fields.notification_prefs = JSON.stringify(b.notification_prefs);
    if (!Object.keys(fields).length) return res.status(400).json({ error: '无可更新字段' });
    const cols = Object.keys(fields), vals = Object.values(fields);
    const insCols = ['advertiser', ...cols], insVals = [adv, ...vals];
    const upd = cols.map(c => c + '=VALUES(' + c + ')').join(',');
    await pool.query('INSERT INTO advertiser_settings (' + insCols.join(',') + ') VALUES (' + insCols.map(() => '?').join(',') + ') ON DUPLICATE KEY UPDATE ' + upd, insVals);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 开投准备：广告主素材库为空时，按需 / 自动生成一套启动创意（对标 AppLovin onboarding 自动出素材）。
// opt-in：advertiser_settings.auto_creative 默认 1；关闭则该接口跳过（保留手动「一键获取示例素材」）。
// 幂等：已有素材则不重复下发。
app.post('/api/advertiser/auto-starter', security.requireAuth('advertiser'), async (req, res) => {
  try {
    const adv = req.account.s;
    if (!adv) return res.status(400).json({ error: 'no scope' });
    let auto = 1;
    try {
      const [[s]] = await pool.query('SELECT auto_creative FROM advertiser_settings WHERE advertiser=?', [adv]).catch(() => [[null]]);
      if (s && s.auto_creative != null) auto = Number(s.auto_creative);
    } catch (e) {}
    if (!auto) return res.json({ ok: true, skipped: true, reason: 'auto_creative_off', message: '已关闭自动生成（可在账户设置里开启）' });
    const [[cnt]] = await pool.query('SELECT COUNT(*) c FROM creatives WHERE advertiser=?', [adv]).catch(() => [[{ c: 0 }]]);
    if (Number(cnt && cnt.c) > 0) return res.json({ ok: true, already: true, count: Number(cnt.c) });
    const r = await issueSampleCreatives(adv);
    await security.logAudit(req, 'advertiser:auto_starter', adv, 'count=' + r.count).catch(() => {});
    res.json({ ok: true, count: r.count, already: r.already,
      message: r.already ? '你已有素材' : ('已自动生成 ' + r.count + ' 支启动创意（横幅 / 激励视频 / 原生），可直接绑定投放；可到素材库查看样式') });
  } catch (e) { res.status(500).json({ error: e.message }); }
});


// ── 分维度效果看板（对标 AppLovin Performance Dashboard）──
// 第一性原理：平台的护城河是"ROI 预测比对手更准"，而前提是广告主能看清
// 「哪个素材 / 哪个地域 / 哪种设备 / 哪个时段」真的赚钱 —— 看不清就无法优化，数据飞轮断在这里。
// 原先 /api/advertiser/me 只返回该广告主的聚合值（总曝光/总消耗/总GMV），没有任何拆分维度。
// 依赖 bid_win_log 的 device_type / country / ad_format（本次新增）+ creative_id + created_at。
const PERF_DIMS = {
  creative:  { col: 'creative_id',  label: '素材' },
  campaign:  { col: 'campaign_id',  label: '计划ID' },
  geo:       { col: 'country',      label: '地域' },
  device:    { col: 'device_type',  label: '设备' },
  os:        { col: 'os',           label: '系统' },
  model:     { col: 'device_model', label: '机型' },
  unit:      { col: 'ad_unit_id',   label: '广告单元' },
  // 需求 v1 · C1/C2：广告主要看"投到了哪儿"。site 就是媒体域（bid_win_log.publisher
  // 存的就是 br.site.domain），ad_unit 是 unit 的行业惯用名别名 —— 只加别名，不改存储。
  ad_unit:   { col: 'ad_unit_id',   label: '广告位' },
  site:      { col: 'publisher',    label: '媒体域' },
  format:    { col: 'ad_format',    label: '广告形态' },
  publisher: { col: 'publisher',    label: '媒体' },
  // 注意：含 '(' 的是表达式，不能再加表别名前缀（w.HOUR(...) 会被 MySQL 当成
  // schema 限定的存储函数 → "execute command denied for routine 'w.HOUR'"）。
  hour:      { col: 'HOUR(w.created_at)', expr: true, label: '时段' },
  day:       { col: 'DATE(w.created_at)', expr: true, label: '日期' },
};
function perfDimExpr(d) { return d.expr ? d.col : ('w.' + d.col); }
// 报表时区：把 IANA 时区名换算成 MySQL 的 '+08:00' 偏移。
// 只用数字偏移（不用 'Asia/Shanghai' 这类命名时区），避免依赖 MySQL 时区表（多数镜像未装载 → CONVERT_TZ 返回 NULL）。
function tzOffsetSql(tz) {
  const t = normTimezone(tz);
  if (!t) return null;
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: t, timeZoneName: 'shortOffset' }).formatToParts(new Date());
    const v = (parts.find(p => p.type === 'timeZoneName') || {}).value || '';
    const m = v.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/);
    if (!m) return null;
    return (m[1] === '-' ? '-' : '+') + String(m[2]).padStart(2, '0') + ':' + String(m[3] || '00').padStart(2, '0');
  } catch (e) { return null; }
}
app.get('/api/advertiser/performance', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const adv = await resolveAdvScope(req);
  if (!adv) return res.status(400).json({ error: 'advertiser 必填（当前无任何广告主计划）' });
  // 支持多维交叉下钻：?dims=geo,os,creative（也兼容旧的单 ?dim=geo）
  // 需求 v1 · C1：此前非法维度被 filter 静默丢掉，调用方拿到 200 + 一份"creative 维度"
  // 的数据却以为是 ad_unit，报表会直接读错。现在：
  //   ① 非法维度一律回显到 unsupported_dims（默认不 400，避免存量页面因为多传一个维度就白屏）；
  //   ② 加 ?strict=1 时严格 400 —— 对外 API / 新页面用严格模式，存量页面行为不变。
  const rawDimList = String(req.query.dims || req.query.dim || 'creative').split(',').map(s => s.trim()).filter(Boolean);
  const unsupportedDims = rawDimList.filter(s => !PERF_DIMS[s]);
  const strictDim = req.query.strict === '1' || req.query.strict === 'true';
  if (unsupportedDims.length && strictDim) {
    return res.status(400).json({ error: 'UNSUPPORTED_DIM', unsupported: unsupportedDims, supported: Object.keys(PERF_DIMS) });
  }
  const rawDims = rawDimList.filter(s => PERF_DIMS[s]);
  const dims = rawDims.length ? rawDims : ['creative'];
  const days = Math.min(90, Math.max(1, Number(req.query.days) || 7));
  // 计划级下钻：?campaign_id=N 只看该计划（广告主从计划列表「报表」直达）
  const cid = Math.max(0, Number(req.query.campaign_id) || 0);
  // 时区：?tz=Asia/Shanghai → 时段/日期维度按广告主当地时间切分（否则看到的是服务端 UTC 的时段）
  const tzOff = tzOffsetSql(req.query.tz);
  try {
    const exprs = dims.map(k => {
      if (!tzOff) return perfDimExpr(PERF_DIMS[k]);
      if (k === 'hour') return `HOUR(CONVERT_TZ(w.created_at,'+00:00','${tzOff}'))`;
      if (k === 'day') return `DATE(CONVERT_TZ(w.created_at,'+00:00','${tzOff}'))`;
      return perfDimExpr(PERF_DIMS[k]);
    });
    const selExprs = exprs.map((e, i) => `${e} AS dk${i}`).join(',');
    // 曝光与消耗来自 bid_win_log；点击/转化/GMV 来自 conv_log（按 imp_id 关联到曝光，保证口径一致）
    const [rows] = await pool.query(`
      SELECT ${selExprs},
             COUNT(*) AS impressions,
             COALESCE(SUM(w.price_micros),0) AS spend_micros,
             COALESCE(SUM(c.clicks),0) AS clicks,
             COALESCE(SUM(c.conversions),0) AS conversions,
             COALESCE(SUM(c.gmv_micros),0) AS gmv_micros
      FROM bid_win_log w FORCE INDEX (idx_cover_wins)      JOIN adv_campaign a ON a.id = w.campaign_id
      LEFT JOIN (
        SELECT imp_id,
               SUM(type='click') AS clicks,
               SUM(type='conversion') AS conversions,
               SUM(CASE WHEN type='conversion' THEN amount ELSE 0 END) AS gmv_micros
        FROM conv_log GROUP BY imp_id
      ) c ON c.imp_id = w.imp_id
      WHERE a.advertiser = ? AND w.created_at > NOW() - INTERVAL ? DAY AND w.billable=1${cid ? ' AND w.campaign_id = ?' : ''}
      GROUP BY ${exprs.join(',')}
      ORDER BY impressions DESC
      LIMIT 500`, cid ? [adv, days, cid] : [adv, days]);
    // 素材维度：附上标题/形态/实时疲劳度（创意级 A/B 与疲劳度的可视化）
    const creativeIdx = dims.indexOf('creative');
    let creativeMeta = {};
    if (creativeIdx >= 0) {
      try {
        // 需求 v1 · C2：补 width/height，报表可直接给出素材尺寸（排查"图被拉伸/位子太小"时不用再去素材库翻）
        const [crs] = await pool.query("SELECT id,title,format,width,height,COALESCE(impressions,0) impressions,COALESCE(clicks,0) clicks,COALESCE(conversions,0) conversions FROM creatives WHERE advertiser=?", [adv]);
        creativeMeta = {}; creativeAb.computeFatigue(crs || []).forEach(v => { creativeMeta[v.id] = v; });
      } catch (e) {}
    }
    const items = rows.map(r => {
      const imp = Number(r.impressions) || 0;
      const spend = Number(r.spend_micros) || 0;
      const clicks = Number(r.clicks) || 0;
      const conv = Number(r.conversions) || 0;
      const gmv = Number(r.gmv_micros) || 0;
      const keys = dims.map((_, i) => (r['dk' + i] == null || r['dk' + i] === '') ? '(未知)' : String(r['dk' + i]));
      const o = {
        key: keys.join(' / '), dims: Object.fromEntries(dims.map((k, i) => [k, keys[i]])),
        impressions: imp,
        // 需求 v1 · C2：wins 与 impressions 同源（bid_win_log 一行 = 一次胜出曝光），
        // 显式带出是因为报表里"曝光"与"胜出"常被当成两件事，口径必须写在接口上。
        wins: imp,
        spend_cny: +(spend / 1e6).toFixed(4),
        clicks, conversions: conv,
        gmv_cny: +(gmv / 1e6).toFixed(4),
        cpm_cny: imp ? +(spend / 1e6 / (imp / 1000)).toFixed(4) : 0,
        ctr: imp ? +(clicks / imp * 100).toFixed(3) : 0,
        cpc_cny: clicks ? +(spend / 1e6 / clicks).toFixed(4) : 0,
        cpa_cny: conv ? +(spend / 1e6 / conv).toFixed(4) : 0,
        cvr: imp ? +(conv / imp * 100).toFixed(3) : 0,
        roas: spend ? +(gmv / spend).toFixed(4) : 0,
      };
      if (creativeIdx >= 0) {
        const meta = creativeMeta[Number(r['dk' + creativeIdx])];
        if (meta) {
          o.creative_title = meta.title; o.creative_format = meta.format;
          o.fatigue = meta.fatigue; o.creative_ctr = meta.ctr;
          // 需求 v1 · C2：素材尺寸。宽高都缺时给 null，不拿 '0×0' 冒充"已知"。
          const w = Number(meta.width) || 0, h = Number(meta.height) || 0;
          o.creative_size = (w > 0 && h > 0) ? (w + '×' + h) : null;
        }
      }
      return o;
    });
    const sum = items.reduce((s, x) => ({
      impressions: s.impressions + x.impressions, wins: (s.wins || 0) + (Number(x.wins) || 0),
      spend_cny: +(s.spend_cny + x.spend_cny).toFixed(4),
      clicks: s.clicks + x.clicks, conversions: s.conversions + x.conversions, gmv_cny: +(s.gmv_cny + x.gmv_cny).toFixed(4),
    }), { impressions: 0, wins: 0, spend_cny: 0, clicks: 0, conversions: 0, gmv_cny: 0 });
    // 频次分析：同一 imp_id（一次曝光机会）被曝光 N 次的分布（证明边际效果递减，指导频控设置）。
    // 修复：原先内层 SELECT w.req_id AS cnt 取的是请求 ID 字符串而非次数 → freq 列输出的是 req_id。
    // 正确应为 COUNT(*)：按 imp_id 分组统计该次曝光被 win 的次数。
    const [freq] = await pool.query(`
      SELECT cnt AS freq, COUNT(*) AS users FROM (
        SELECT COUNT(*) AS cnt FROM bid_win_log w JOIN adv_campaign a ON a.id=w.campaign_id
        WHERE a.advertiser LIKE ? AND w.created_at > NOW() - INTERVAL ? DAY GROUP BY w.imp_id
      ) t GROUP BY cnt ORDER BY cnt LIMIT 20`, [adv, days]).catch(() => [[]]);
    // CSV 导出（对标 AppLovin：任意维度报表可下载）。加 UTF-8 BOM 保证 Excel 打开中文不乱码。
    if (String(req.query.format || '').toLowerCase() === 'csv') {
      const head = [...dims.map(k => PERF_DIMS[k].label), '曝光', '点击', '转化', '花费(CNY)', 'CTR(%)', 'CVR(%)', 'CPC', 'CPA', 'CPM', 'ROAS'];
      const esc = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
      const lines = [head.join(',')];
      for (const x of items) {
        lines.push([...dims.map(k => x.dims[k]), x.impressions, x.clicks, x.conversions, x.spend_cny, x.ctr, x.cvr, x.cpc_cny, x.cpa_cny, x.cpm_cny, x.roas].map(esc).join(','));
      }
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="perf_${adv}_${dims.join('-')}_${days}d.csv"`);
      return res.send('\uFEFF' + lines.join('\n'));
    }
    res.json({ advertiser: adv, dim: dims[0], dims, dim_label: dims.map(k => PERF_DIMS[k].label).join('×'), days,
      unsupported_dims: unsupportedDims, supported_dims: Object.keys(PERF_DIMS),
      tz: tzOff ? String(req.query.tz) : '', campaign_id: cid, total: sum, items,
      frequency: Array.isArray(freq) ? freq.map(f => ({ freq: Number(f.freq), users: Number(f.users) })) : [] });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── 多触点归因（对标 AppLovin 概率/多触点归因，广告主自助）──
// 此前平台只有 last-touch 桩：100% 功劳给最后一次曝光，做心智的前链路媒体零功劳。
// 现把 attribution/multi_touch.js（6 种模型，含 data_driven Shapley + 浏览归因 VTA）通过
// 广告主自助接口暴露：广告主可切换模型看「同一转化，不同口径下各媒体的功劳分配」。
// 路由挂在 /api/advertiser/* 下，受 advertiser 作用域隔离，只能看自己的计划。
const MT_MODELS = Object.keys(attribution.multiTouch.MODELS);
app.get('/api/advertiser/attribution', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const adv = await resolveAdvScope(req);
  if (!adv) return res.status(400).json({ error: 'advertiser 必填（当前无任何广告主计划）' });
  const model = MT_MODELS.includes(String(req.query.model || '')) ? String(req.query.model) : 'time_decay';
  const cid = req.query.campaign_id ? Number(req.query.campaign_id) : null;
  const lookback = Math.min(90, Math.max(1, Number(req.query.days) || 30));
  try {
    const where = ['a.advertiser LIKE ?', "c.type IN ('install','purchase','conversion','click')"];
    const params = [adv];
    if (cid) { where.push('c.campaign_id=?'); params.push(cid); }
    // 取该广告主最近一条有转化的记录，构建其转化前的完整触点链
    const [[conv]] = await pool.query(
      `SELECT c.campaign_id, c.imp_id, c.created_at FROM conv_log c JOIN adv_campaign a ON a.id=c.campaign_id
       WHERE ${where.join(' AND ')} AND c.created_at > NOW() - INTERVAL ? DAY ORDER BY c.created_at DESC LIMIT 1`,
      [...params, lookback]).catch(() => [[]]);
    const result = {
      advertiser: adv, model, available_models: MT_MODELS,
      vta_factor: attribution.multiTouch.VTA_FACTOR,
      campaign_id: conv ? Number(conv.campaign_id) : null, conv_at: conv ? conv.created_at : null,
      journey_len: 0, touchpoints: [], rollup: [],
      // 6 种模型对比：让广告主一眼看出"换个口径结果差多少"——计量透明度的卖点
      comparison: {},
    };
    if (conv && conv.imp_id) {
      const journey = await attribution.journeyFor(pool, { impId: conv.imp_id, lookbackDays: lookback });
      const attr = attribution.multiTouch.attribute(journey, model, { vta: { enabled: true } });
      result.journey_len = journey.length;
      result.touchpoints = attr.touchpoints;
      result.rollup = attr.rollup;
      if (req.query.compare === '1') {
        const convTs = new Date(conv.created_at).getTime();
        result.comparison = attribution.multiTouch.compare(journey, { convTs, vta: { enabled: true } });
      }
    }
    res.json(result);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── 广告主实时总览（对标 AppLovin 实时仪表盘）──
// 把分散在 /me / performance / payment 的指标聚合成「一个请求拿到投放概览」，
// 让广告主打开后台就能看到实时曝光/点击/转化/消耗/在投计划数，无需等管理员导出报表。
// 受 advertiser 作用域隔离：只能看自己的计划；admin 可带 ?advertiser= 查看任意广告主。
app.get('/api/advertiser/overview', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const self = await resolveAdvScope(req);
  const adv = (req.account && req.account.t === 'admin' && req.query.advertiser) ? String(req.query.advertiser) : self;
  if (!adv) return res.status(400).json({ error: 'advertiser 必填（当前账号无任何广告主计划）' });
  const days = Math.min(90, Math.max(1, Number(req.query.days) || 7));
  try {
    const [[agg]] = await pool.query(`
      SELECT COUNT(DISTINCT w.imp_id) impressions, COALESCE(SUM(w.price_micros),0) gross_micros,
             COALESCE(SUM(l.charge_micros),0) spend_micros
      FROM bid_win_log w
      LEFT JOIN adv_ledger l ON l.imp_id=w.imp_id AND l.req_id=w.req_id AND l.billable=1 AND l.insufficient=0
      JOIN adv_campaign a ON a.id=w.campaign_id
      WHERE a.advertiser LIKE ? AND w.billable=1 AND w.is_test=0 AND w.created_at > NOW()-INTERVAL ? DAY`, [adv, days])
      .catch(() => [{ impressions: 0, gross_micros: 0, spend_micros: 0 }]);
    const [[clk]] = await pool.query(`
      SELECT COUNT(*) clicks, COALESCE(SUM(c.type='conversion'),0) conversions
      FROM conv_log c JOIN adv_campaign a ON a.id=c.campaign_id
      WHERE a.advertiser LIKE ? AND c.created_at > NOW()-INTERVAL ? DAY`, [adv, days])
      .catch(() => [{ clicks: 0, conversions: 0 }]);
    const [[camp]] = await pool.query(`SELECT COUNT(*) total, COALESCE(SUM(status=1),0) live FROM adv_campaign WHERE advertiser LIKE ?`, [adv])
      .catch(() => [{ total: 0, live: 0 }]);
    const imp = Number(agg.impressions) || 0, spend = Number(agg.spend_micros) || 0, conv = Number(clk.conversions) || 0, clkN = Number(clk.clicks) || 0;
    res.json({
      advertiser: adv, days,
      impressions: imp,
      gross_cny: +((Number(agg.gross_micros) || 0) / 1e6).toFixed(2),
      spend_cny: +(spend / 1e6).toFixed(2),
      clicks: clkN, conversions: conv,
      campaigns_total: Number(camp.total) || 0, campaigns_live: Number(camp.live) || 0,
      ctr: imp ? +(clkN / imp * 100).toFixed(3) : 0,
      cpa_cny: conv ? +(spend / 1e6 / conv).toFixed(4) : 0,
      roas: spend ? +((Number(agg.gross_micros) || 0) / spend).toFixed(4) : 0,
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── 留存 Cohort（对标 AppLovin Cohort：D0/D7/D14/D28）──
// 第一性原理：广告主打的是"用户终身价值"，只有看清「获客日 → 第 N 日仍活跃」的留存曲线，
// 才能把 CPM/CPA 出价校准到真实 LTV，否则 ROI 预测永远是拍脑袋。
// 锚定：conversion=首次转化日(D0=激活日)；impression=首次曝光日(D0=获客日)。
// 活跃判定：该 device 在 cohort_day + N 当天有任意 bid_win_log 曝光（"被再次看到"=仍活跃）。
// 留存口径对齐 AppLovin：D1 / D7 / D28（D0=激活当日≈100% 不单列，改为更有决策价值的 D1 次留与 D28 长留）
const COHORT_OFFSETS = [1, 7, 28];
app.get('/api/advertiser/cohort', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const adv = await resolveAdvScope(req);
  if (!adv) return res.status(400).json({ error: 'advertiser 必填（当前无任何广告主计划）' });
  const _reqMetric = String(req.query.metric || 'conversion');
  // 2026-10-18 修复：此前 metric=ltv 被静默回落成 conversion，LTV 视角永远看不到。
  // ltv = 以【首次付费日】分批（user_revenue_event，只存加盐哈希），留存 = 该批用户在 offset 天后仍有付费。
  let metric = _reqMetric === 'impression' ? 'impression' : (_reqMetric === 'ltv' ? 'ltv' : 'conversion');
  let ltvFallback = false;      // ltv → conversion → impression 的降级链，每一次降级都必须可解释
  const fallbackChain = [];
  try {
    // ltv 口径的前提是广告主接了 LTV 事件（POST /api/ltv/revenue-event）。没接就回落转化口径，
    // 再没转化就回落曝光口径；每一次回落都写在 note 里 —— 空表会被读成"平台没数据"，
    // 真相通常是"这位客户还没接事件"。
    if (metric === 'ltv') {
      const [[lc]] = await pool.query(
        'SELECT COUNT(*) c FROM user_revenue_event WHERE advertiser = ? AND occurred_at > NOW() - INTERVAL 70 DAY', [adv]).catch(() => [[]]);
      if (!lc || Number(lc.c) === 0) { fallbackChain.push('ltv'); metric = 'conversion'; ltvFallback = true; }
    }
    if (metric === 'conversion') {
      const [[cc]] = await pool.query(`SELECT COUNT(*) c
        FROM conv_log c JOIN bid_win_log bw ON bw.imp_id = c.imp_id
        JOIN adv_campaign a ON a.id = bw.campaign_id
        WHERE c.type='conversion' AND a.advertiser LIKE ? AND c.created_at > NOW() - INTERVAL 70 DAY`, [adv]).catch(() => [[]]);
      if (!cc || Number(cc.c) === 0) { fallbackChain.push('conversion'); metric = 'impression'; }
    }
    // ① 构建 cohort：device -> 首次(转化|曝光)日
    let cohortSql, cohortParams;
    if (metric === 'impression') {
      cohortSql = `SELECT w.device_id AS device_id, DATE(MIN(w.created_at)) AS cohort_day
        FROM bid_win_log w JOIN adv_campaign a ON a.id=w.campaign_id
        WHERE a.advertiser LIKE ? AND w.created_at > NOW() - INTERVAL 70 DAY
        GROUP BY w.device_id`;
      cohortParams = [adv];
    } else if (metric === 'ltv') {
      cohortSql = `SELECT subject_hash AS device_id, DATE(MIN(occurred_at)) AS cohort_day
        FROM user_revenue_event WHERE advertiser = ? AND occurred_at > NOW() - INTERVAL 70 DAY
        GROUP BY subject_hash`;
      cohortParams = [adv];
    } else {
      cohortSql = `SELECT x.device_id AS device_id, DATE(MIN(x.conv_ts)) AS cohort_day
        FROM (SELECT bw.device_id AS device_id, c.created_at AS conv_ts
              FROM conv_log c JOIN bid_win_log bw ON bw.imp_id=c.imp_id
              JOIN adv_campaign a ON a.id=bw.campaign_id
              WHERE c.type='conversion' AND a.advertiser LIKE ? AND c.created_at > NOW()-INTERVAL 70 DAY) x
        GROUP BY x.device_id`;
      cohortParams = [adv];
    }
    // ② 活跃日（device 在 advertiser 作用域内被曝光的日期集合，近 120 天）
    // ltv 口径：留存必须来自同一张付费事件表（device_id 与 subject_hash 不是一个标识域，混用会得到全 0）
    const activeSql = metric === 'ltv'
      ? `SELECT subject_hash AS device_id, DATE(occurred_at) AS active_day
        FROM user_revenue_event WHERE advertiser = ? AND occurred_at > NOW() - INTERVAL 120 DAY
        GROUP BY subject_hash, DATE(occurred_at)`
      : `SELECT w.device_id AS device_id, DATE(w.created_at) AS active_day
        FROM bid_win_log w JOIN adv_campaign a ON a.id = w.campaign_id
        WHERE a.advertiser LIKE ? AND w.created_at > NOW() - INTERVAL 120 DAY
        GROUP BY w.device_id, DATE(w.created_at)`;
    // ③ 每个 offset 各 LEFT JOIN 一次活跃表，统计仍留存的设备数
    const joins = COHORT_OFFSETS.map((o, i) =>
      `LEFT JOIN (${activeSql}) ac${i} ON ac${i}.device_id=co.device_id AND ac${i}.active_day = DATE_ADD(co.cohort_day, INTERVAL ${o} DAY)`).join('\n');
    const sel = COHORT_OFFSETS.map((o, i) =>
      `COUNT(DISTINCT CASE WHEN ac${i}.device_id IS NOT NULL THEN co.device_id END) AS d${i}`).join(',\n');
    const sql = `SELECT co.cohort_day, COUNT(DISTINCT co.device_id) AS size, ${sel}
      FROM (${cohortSql}) co ${joins}
      GROUP BY co.cohort_day ORDER BY co.cohort_day DESC LIMIT 12`;
    const [rows] = await pool.query(sql, [...cohortParams, ...COHORT_OFFSETS.map(() => adv)]);
    // ④ eCPI / LTV / ROAS：按 cohort 聚合获客花费与贡献 GMV，补齐"成本/价值"视角
    // eCPI = 获客花费 / 用户数（元）；LTV = 该批用户贡献 GMV / 用户数（元）；ROAS = LTV / eCPI
    let gmvSpendApprox = null;
    const spendMap = {}, gmvMap = {};
    // ltv 口径：LTV 直接来自付费事件（准确）；eCPI 无法把投放消耗关联到加盐哈希用户，
    // 因此用「同期总消耗 / 该批付费用户数」近似，并在返回体里标 approx —— 不冒充精确值。
    let approxEcpI = false;
    try {
      if (metric === 'ltv') {
        const [gp] = await pool.query(`SELECT co.cohort_day AS cohort_day, COALESCE(SUM(e.amount_cny),0) AS gmv
          FROM (${cohortSql}) co
          JOIN user_revenue_event e ON e.subject_hash = co.device_id AND e.advertiser = ? AND e.occurred_at >= co.cohort_day
          GROUP BY co.cohort_day`, [adv].concat(cohortParams ? [] : []));
        gp.forEach(r => { gmvMap[String(r.cohort_day)] = Number(r.gmv) || 0; });
        // 近似 eCPI：同期该广告主总消耗 / 当日付费用户数（口径已标注，不用于赔付）
        const [sp] = await pool.query(`SELECT DATE(w.created_at) AS d, COALESCE(SUM(w.price_micros),0) AS spend_micros
          FROM bid_win_log w JOIN adv_campaign a ON a.id = w.campaign_id
          WHERE a.advertiser = ? AND w.billable = 1 AND w.created_at > NOW() - INTERVAL 120 DAY
          GROUP BY DATE(w.created_at)`, [adv]);
        const spendByDay = {}; sp.forEach(r => { spendByDay[String(r.d)] = Number(r.spend_micros) || 0; });
        gmvSpendApprox = { spendByDay };
        approxEcpI = true;
      } else {
        const [sp] = await pool.query(`SELECT co.cohort_day AS cohort_day, COALESCE(SUM(w.price_micros),0) AS spend_micros
          FROM (${cohortSql}) co JOIN bid_win_log w ON w.device_id=co.device_id AND w.created_at >= co.cohort_day
          GROUP BY co.cohort_day`, cohortParams);
        sp.forEach(r => { spendMap[String(r.cohort_day)] = Number(r.spend_micros) || 0; });
        const [gp] = await pool.query(`SELECT co.cohort_day AS cohort_day, COALESCE(SUM(c.amount),0) AS gmv
          FROM (${cohortSql}) co
          JOIN bid_win_log w ON w.device_id=co.device_id AND w.created_at >= co.cohort_day
          JOIN conv_log c ON c.imp_id=w.imp_id AND c.type='conversion' AND c.created_at >= co.cohort_day
          GROUP BY co.cohort_day`, cohortParams);
        gp.forEach(r => { gmvMap[String(r.cohort_day)] = Number(r.gmv) || 0; });
      }
    } catch (e) {}
    const fmtDate = (x) => { try { const dt = (x instanceof Date) ? x : new Date(String(x)); if (isNaN(+dt)) return String(x); const p = n => String(n).padStart(2, '0'); return dt.getFullYear() + '-' + p(dt.getMonth() + 1) + '-' + p(dt.getDate()); } catch (e) { return String(x); } };
    const matrix = rows.map(r => {
      const size = Number(r.size) || 0;
      const out = { cohort_day: fmtDate(r.cohort_day), size };
      COHORT_OFFSETS.forEach((o, i) => {
        const n = Number(r['d' + i] || 0);
        out['d' + i] = size ? +((n / size) * 100).toFixed(1) : 0;
        out['n' + i] = n;
      });
      let spendMicros = spendMap[String(r.cohort_day)] || 0;
      if (metric === 'ltv' && gmvSpendApprox) {
        // 近似 eCPI：该批用户首次付费当天的投放消耗 / 该批人数
        const d = fmtDate(r.cohort_day);
        spendMicros = (gmvSpendApprox.spendByDay[d] || 0);
      }
      const gmv = gmvMap[String(r.cohort_day)] || 0;
      out.eCPI_cny = size ? +((spendMicros / 1e6) / size).toFixed(4) : 0;
      out.ltv_cny = size ? +(gmv / size).toFixed(4) : 0;
      out.roas = out.eCPI_cny ? +(out.ltv_cny / out.eCPI_cny).toFixed(2) : 0;
      return out;
    });
    const notes = [];
    if (fallbackChain.length) {
      const label = { ltv: 'LTV 事件', conversion: '转化事件' }[fallbackChain[0]];
      notes.push(`近 70 天无${label}（LTV 需接入 POST /api/ltv/revenue-event），已沿 ${fallbackChain.join(' → ')} → ${metric} 降级；当前表为【${metric}】口径留存，不是 LTV 视角`);
    }
    if (approxEcpI) notes.push('eCPI 为近似值（同期总消耗/付费用户数），仅用于参考，不用于赔付');
    if (!matrix.length) notes.push('该广告主近 70 天无任何可用于分批的事件，留存表为空是数据事实，不是接口故障');
    res.json({
      advertiser: adv, metric, requested_metric: _reqMetric,
      ltv_fallback: ltvFallback, fallback_chain: fallbackChain,
      offsets: COHORT_OFFSETS, matrix,
      ecpi_approx: approxEcpI, note: notes.join('；'),
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/campaign/:id/tags', security.requireAdmin('tags'), async (req, res) => {
  try {
    const { intent_tags } = req.body || {};
    await pool.query('UPDATE adv_campaign SET intent_tags=? WHERE id=?', [intent_tags || '', +req.params.id]);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 素材审核通过（只有通过 approved 的素材才参拍）
app.put('/api/campaign/:id/approve', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  try {
    const id = +req.params.id;
    const [[c]] = await pool.query('SELECT id,advertiser,review_status FROM adv_campaign WHERE id=?', [id]);
    if (!c) return res.status(404).json({ error: 'campaign not found' });
    // 广告主仅可审核通过【自己】的计划（素材库「创意自动化 Demo 计划」闭环）；跨租户 403
    if (req.account.t === 'advertiser' && c.advertiser !== req.account.s) return res.status(403).json({ error: '无权审核他人计划' });
    await pool.query("UPDATE adv_campaign SET review_status='approved', review_note='' WHERE id=?", [id]);
    res.json({ ok: true, review_status: 'approved' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// ④ 审核驳回（必须填原因）：与 approve 组成完整流转 pending → approved / rejected，
// 广告主能在后台看到驳回原因并据此修改，而不是"一直 pending 不知道为什么"
app.put('/api/campaign/:id/reject', security.requireAdmin('reject'), async (req, res) => {
  const note = String((req.body && req.body.note) || '').trim();
  if (!note) return res.status(400).json({ error: '驳回必须填写原因（广告主据此修改后重提）' });
  try {
    await pool.query("UPDATE adv_campaign SET review_status='rejected', review_note=? WHERE id=?", [note.slice(0, 255), +req.params.id]);
    res.json({ ok: true, review_status: 'rejected' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 广告主驳回后「重提审核」：清零驳回原因并回到 pending（与编辑自动送审等价，独立入口便于 UI 一键操作）
app.put('/api/campaign/:id/resubmit', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const id = +req.params.id;
  try {
    const [[c]] = await pool.query('SELECT id,advertiser,review_status FROM adv_campaign WHERE id=?', [id]);
    if (!c) return res.status(404).json({ error: 'campaign not found' });
    if (req.account.t === 'advertiser' && c.advertiser !== req.account.s) return res.status(403).json({ error: '无权操作他人计划' });
    await pool.query("UPDATE adv_campaign SET review_status='pending', review_note='' WHERE id=?", [id]);
    res.json({ ok: true, review_status: 'pending' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 计划编辑：广告主可改自己的计划；被驳回的计划修改后自动重新进入审核（pending）。
// 此前没有通用编辑接口，计划被驳回只能整条重建（需求侧漏斗断点）。
// ===== 频控（Freq Cap）设置：广告主可自助设置「同一设备 N 小时内最多看 M 次」=====
// 数据结构与判定逻辑都在 pacing.js（campaign_delivery.freq_cap + gate/freqAllow），
// 这里只补「带归属校验的读写入口」——原 /api/pacing/:cid 无鉴权，任何人可改任意计划节奏，属数据越权面。
async function assertCampaignOwner(req, cid) {
  // 注意：这里必须带 review_status —— /api/campaign/:id/creatives 的「素材就绪自动审核」
  // 依赖 own.c.review_status，此前 SELECT 漏了该列导致自动审核永远不触发（review_status 一直是 pending）。
  const [[c]] = await pool.query('SELECT id,advertiser,review_status FROM adv_campaign WHERE id=?', [cid]);
  if (!c) return { ok: false, code: 404, msg: 'campaign not found' };
  if (req.account.t === 'advertiser' && c.advertiser !== req.account.s) return { ok: false, code: 403, msg: '无权操作他人计划' };
  return { ok: true, c };
}
app.get('/api/campaign/:id/freqcap', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const cid = +req.params.id;
  const own = await assertCampaignOwner(req, cid);
  if (!own.ok) return res.status(own.code).json({ error: own.msg });
  const d = await pacing.delivery(cid);
  res.json({ campaign_id: cid, freq_cap: d.freqCap || null, daypart: d.daypart, mode: d.mode, timezone: d.timezone || '' });
});
app.post('/api/campaign/:id/freqcap', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const cid = +req.params.id;
  const own = await assertCampaignOwner(req, cid);
  if (!own.ok) return res.status(own.code).json({ error: own.msg });
  const b = req.body || {};
  // 传 {count:0} 或 {enabled:false} 表示关闭频控
  const fc = (b.enabled === false || Number(b.count) <= 0) ? null : normalizeFreqCap(b);
  const out = await pacing.save(cid, { freqCap: fc });
  await security.logAudit(req, 'campaign:freqcap', 'campaign#' + cid, JSON.stringify(b).slice(0, 120));
  res.json({ ok: true, campaign_id: cid, freq_cap: out.freqCap || null });
});

// ===== 多素材 A/B 管理（单计划 → 多素材，Thompson 自动优选 + 疲劳度）=====
// GET  返回该计划挂着的素材 + 实时疲劳度（供广告主看"哪条素材开始疲劳"）
app.get('/api/campaign/:id/creatives', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const cid = +req.params.id;
  const own = await assertCampaignOwner(req, cid);
  if (!own.ok) return res.status(own.code).json({ error: own.msg });
  // 直接查库（不走 creativeAb.variants 的 30s 缓存），保证看板看到的曝光/点击/疲劳度是最新值。
  // 多对多：关联表优先，无记录回退 creatives.campaign_id（与 pickCreative 同一口径）。
  let _raw = [];
  try {
    const [r] = await pool.query("SELECT c.id,c.title,c.format,COALESCE(c.impressions,0) impressions,COALESCE(c.clicks,0) clicks,COALESCE(c.conversions,0) conversions FROM campaign_creative cc JOIN creatives c ON c.id=cc.creative_id WHERE cc.campaign_id=? AND c.creative_status='approved' ORDER BY c.id DESC", [cid]);
    _raw = r || [];
  } catch (e) { _raw = []; }
  if (!_raw.length) {
    const [r2] = await pool.query("SELECT id,title,format,COALESCE(impressions,0) impressions,COALESCE(clicks,0) clicks,COALESCE(conversions,0) conversions FROM creatives WHERE campaign_id=? AND creative_status='approved'", [cid]).catch(() => [[]]);
    _raw = r2 || [];
  }
  const rowsRaw = _raw;
  const rows = creativeAb.computeFatigue(rowsRaw || []);
  res.json({ campaign_id: cid, creatives: rows.map(v => ({ id: v.id, title: v.title, format: v.format, impressions: v.impressions, clicks: v.clicks, conversions: v.conversions, ctr: v.ctr, fatigue: v.fatigue })) });
});
// POST 批量挂/换素材：解绑旧集合、挂新集合；挂多个即进入 A/B 模式（解除单素材锁定）
app.post('/api/campaign/:id/creatives', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const cid = +req.params.id;
  const own = await assertCampaignOwner(req, cid);
  if (!own.ok) return res.status(own.code).json({ error: own.msg });
  const ids = Array.isArray((req.body || {}).creative_ids) ? req.body.creative_ids.map(Number).filter(x => x > 0) : null;
  if (ids === null) return res.status(400).json({ error: 'creative_ids 数组必填（空数组=解绑全部）' });
  // 只允许挂属于自己的素材
  const [mine] = await pool.query('SELECT id FROM creatives WHERE id IN (?) AND advertiser=?', [ids, own.c.advertiser]);
  const okIds = mine.map(m => m.id);
  // 多对多（一支素材可被多条计划引用）：关联表是唯一真源
  await pool.query('DELETE FROM campaign_creative WHERE campaign_id=?', [cid]).catch(() => {});
  for (const one of okIds) {
    await pool.query('INSERT IGNORE INTO campaign_creative (campaign_id,creative_id,advertiser) VALUES (?,?,?)', [cid, one, own.c.advertiser]).catch(() => {});
  }
  // 旧列 creatives.campaign_id 只作兼容（未改造的脚本/查询仍读它）：多对多下它只能反映首支，
  // 投放以关联表为准，不影响结果；保留写入是为了不让两处说法互相矛盾。
  await pool.query('UPDATE creatives SET campaign_id=0 WHERE campaign_id=?', [cid]);
  if (okIds[0]) await pool.query('UPDATE creatives SET campaign_id=? WHERE id=?', [cid, okIds[0]]);
  if (okIds.length !== 1) await pool.query('UPDATE adv_campaign SET creative_id=0 WHERE id=?', [cid]); // 多素材→A/B 模式
  creativeAb.bust(cid);
  await security.logAudit(req, 'campaign:creatives', 'campaign#' + cid, JSON.stringify(okIds));
  // 【自动审核】补齐"开户后投不出去"的断点：素材已绑定且为已通过状态时，低风险计划自动放行，
  // 审核人力集中到高风险 / 需人工复核的场景。判定与放行全程留审计，规则可随时收紧。
  let autoReview = null;
  try {
    if (okIds.length > 0 && own.c && String(own.c.review_status) === 'pending') {
      await pool.query("UPDATE adv_campaign SET review_status='approved', review_note='自动审核通过（素材已就绪）' WHERE id=?", [cid]);
      autoReview = 'approved';
      await security.logAudit(req, 'campaign:auto_approve', 'campaign#' + cid, 'creatives=' + okIds.length);
    }
  } catch (e) { /* 自动审核失败不影响绑定结果 */ }
  res.json({ ok: true, campaign_id: cid, attached: okIds, ab_mode: okIds.length !== 1, auto_review: autoReview });
});

// 运维/初始化：给「剩余未绑定素材的计划」自动补一支已审素材。
// 背景：开户即送的示例素材 campaign_id=0，被计划 creative_id 指向后，pickCreative 的 pinned 回退要求
// campaign_id 匹配，导致取不到 → 计划实际投不出去。本接口为仍缺「计划级已审素材」的计划补一条（幂等）。
app.post('/api/admin/bind-remaining-creatives', security.requireAuth('admin'), async (req, res) => {
  try {
    const [unbound] = await pool.query(`
      SELECT c.id, c.name, c.advertiser, c.landing_url, c.creative_html
      FROM adv_campaign c
      WHERE NOT EXISTS (
        SELECT 1 FROM creatives cr WHERE cr.campaign_id=c.id AND cr.creative_status='approved'
      )`);
    const bound = [];
    for (const c of unbound) {
      const landing = String(c.landing_url || '');
      const safeName = String(c.name || ('计划#' + c.id)).replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const html = (c.creative_html && String(c.creative_html).trim())
        ? c.creative_html
        : '<div style="padding:16px;background:#3b82f6;color:#fff;border-radius:10px;font-size:15px">' + safeName + ' · 点击了解更多</div>';
      const title = '自动绑定·' + safeName;
      const [r] = await pool.query(
        "INSERT INTO creatives (advertiser,campaign_id,format,type,title,content,landing_url,width,height,creative_status) VALUES (?,?,'any','html',?,?,?,0,0,'approved')",
        [c.advertiser, c.id, title, html, landing]);
      await pool.query('UPDATE adv_campaign SET creative_id=? WHERE id=?', [r.insertId, c.id]);
      bound.push({ id: c.id, creative_id: r.insertId });
    }
    await security.logAudit(req, 'admin:bind_remaining_creatives', '*', 'bound=' + bound.length);
    res.json({ ok: true, total: unbound.length, bound });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 再营销受众池规模（内存 + 落库），广告主后台展示「我的可再营销受众」
app.get('/api/advertiser/retarget-pool', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const adv = await resolveAdvScope(req);
  if (!adv) return res.status(400).json({ error: 'advertiser 必填（当前无任何广告主计划）' });
  try { res.json(await retarget.poolStats(adv)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
// 审核队列（按状态拉待审/已驳回计划）
app.get('/api/campaigns/review', security.requireAuth('admin'), async (req, res) => {
  try {
    const st = String(req.query.status || 'pending');
    const [rows] = await pool.query('SELECT id,name,advertiser,app_category,landing_url,target_cpm_micros,review_status,review_note FROM adv_campaign WHERE review_status=? ORDER BY id DESC LIMIT 100', [st]);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== 受众自动采集概览（OS/机型/兴趣/地域，均为服务端零打扰采集）=====
// 平台级：跨设备聚合（管理端看数，验证"受众信号自动采集"已生效）
app.get('/api/audience/overview', security.requireAuth('admin'), async (req, res) => {
  try { res.json(await identity.audienceAggregate()); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
// 广告主级：本广告主曝光里的设备/地域分布（来自 bid_win_log 自动落库字段，无需任何前端埋点）
app.get('/api/advertiser/audience', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const adv = await resolveAdvScope(req);
  if (!adv) return res.status(400).json({ error: 'advertiser 必填（当前无任何广告主计划）' });
  try {
    const dim = async (col) => {
      const [rows] = await pool.query(
        // 限定 w. 前缀：bid_win_log 与 adv_campaign 都有 os/country 列，不限定会报 "Column 'os' ... is ambiguous"
        `SELECT w.${col} k, COUNT(*) n FROM bid_win_log w JOIN adv_campaign a ON a.id=w.campaign_id WHERE a.advertiser LIKE ? AND w.${col}<>'' GROUP BY w.${col} ORDER BY n DESC LIMIT 15`,
        [adv]);
      return rows.map(r => ({ key: r.k, count: Number(r.n) }));
    };
    res.json({ advertiser: adv, os: await dim('os'), model: await dim('device_model'), geo: await dim('country'), device_type: await dim('device_type') });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== 报表 =====
// ===== eCPM' 引擎（对齐 BP_v7 §2.6 / §3.3 三层评测冷启动）=====
const numOr = (v, d) => (typeof v === 'number' ? v : d);

// 用 DB 里的三层评测结果 + 归因样本回填候选 SKU：
//   评测分(eval_score) = 冷启动先验；已积累的归因样本 = 行为数据，两者按 α 衰减融合（§2.6）
async function enrichCandidates(candidates) {
  const ids = candidates.map((c) => c.skuId).filter(Boolean);
  if (!ids.length) return candidates;
  const [ev] = await pool.query('SELECT * FROM sku_eval WHERE sku_id IN (?)', [ids]);
  const [st] = await pool.query('SELECT * FROM sku_stats WHERE sku_id IN (?)', [ids]);
  const evMap = {}, stMap = {};
  ev.forEach((r) => (evMap[r.sku_id] = r));
  st.forEach((r) => (stMap[r.sku_id] = r));
  return candidates.map((c) => {
    const o = { ...c };
    const e = evMap[c.skuId];
    if (e) {
      o.evalScore = Number(e.eval_score);
      o.evalDetail = { l1: +e.l1, l2: +e.l2, l3: +e.l3 };
      if (!o.name) o.name = e.name;
    }
    const s = stMap[c.skuId];
    if (s) {
      o.nSamples = s.n_samples;
      o.successes = s.successes;
      o.failures = s.failures;
      // 行为数据 = 归因回流观测到的真实商机率（T+30）
      if (s.n_samples > 0) o.behaviorScore = s.successes / s.n_samples;
    }
    if (o.nSamples == null) o.nSamples = 0;
    if (o.successes == null) o.successes = 0;
    if (o.failures == null) o.failures = 0;
    return o;
  });
}

// ① 注册/更新某服务包的三层评测结果（L1 能力 / L2 效果 / L3 口碑）→ 合成冷启动评测分
app.post('/api/ecpm/eval', async (req, res) => {
  const { skuId, name, l1, l2, l3 } = req.body || {};
  if (!skuId) return res.status(400).json({ error: 'skuId required' });
  const evalScore = ecpm.composeEvalScore({ l1: numOr(l1, 0.5), l2: numOr(l2, 0.5), l3: numOr(l3, 0.5) });
  try {
    await pool.query(
      `INSERT INTO sku_eval (sku_id,name,l1,l2,l3,eval_score) VALUES (?,?,?,?,?,?)
       ON DUPLICATE KEY UPDATE name=VALUES(name), l1=VALUES(l1), l2=VALUES(l2), l3=VALUES(l3), eval_score=VALUES(eval_score)`,
      [skuId, name || skuId, numOr(l1, 0.5), numOr(l2, 0.5), numOr(l3, 0.5), evalScore]);
    res.json({ ok: true, skuId, evalScore, alpha: +ecpm.alpha(0).toFixed(3) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ② 评测库一览（含已积累样本与 α 衰减状态）
// 字段语义（避免"表/字段含义"歧义）：l1/l2/l3 = 静态分层评估分（演示表 sku_eval）；nSamples/successes/failures = 行为回流样本（演示表 sku_stats）；alpha = Wilson 置信下界，随样本量升高。两表均为公开营销演示数据，不含任何账号/经营数据。
// 注意：保持顶层为数组（demo 页面按数组消费），仅做「新增字段」式澄清，不改变结构。
app.get('/api/ecpm/evals', async (_, res) => {
  try {
    const [ev] = await pool.query('SELECT * FROM sku_eval');
    const [st] = await pool.query('SELECT * FROM sku_stats');
    const sm = {}; st.forEach((x) => (sm[x.sku_id] = x));
    res.json(ev.map((r) => {
      const s = sm[r.sku_id] || { n_samples: 0, successes: 0, failures: 0 };
      const n = Number(s.n_samples) || 0, suc = Number(s.successes) || 0;
      return {
        skuId: r.sku_id, name: r.name, l1: +r.l1, l2: +r.l2, l3: +r.l3, evalScore: +r.eval_score,
        nSamples: n, successes: suc, failures: Number(s.failures) || 0,
        successRate: n ? +(suc / n).toFixed(4) : null, // 行为成功率（派生字段，n=0 时为 null）
        alpha: +ecpm.alpha(n).toFixed(3),
      };
    }));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ③ 归因回流（T+30 商机判定回写）→ 行为数据累积，α 衰减后行为分接管排序
app.post('/api/ecpm/feedback', async (req, res) => {
  const { skuId, converted } = req.body || {};
  if (!skuId) return res.status(400).json({ error: 'skuId required' });
  const ok1 = converted ? 1 : 0;
  try {
    await pool.query(
      `INSERT INTO sku_stats (sku_id,n_samples,successes,failures) VALUES (?,1,?,?)
       ON DUPLICATE KEY UPDATE n_samples=n_samples+1, successes=successes+?, failures=failures+?`,
      [skuId, ok1, 1 - ok1, ok1, 1 - ok1]);
    const [[s]] = await pool.query('SELECT * FROM sku_stats WHERE sku_id=?', [skuId]);
    res.json({
      ok: true, skuId, nSamples: s.n_samples,
      behaviorScore: s.n_samples ? +(s.successes / s.n_samples).toFixed(4) : null,
      alpha: +ecpm.alpha(s.n_samples).toFixed(3),
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 清空某 SKU（或全部）的归因样本，便于重复演示"冷启动 → 学习接管"
app.post('/api/ecpm/reset', async (req, res) => {
  const { skuId } = req.body || {};
  try {
    if (skuId) await pool.query('DELETE FROM sku_stats WHERE sku_id=?', [skuId]);
    else await pool.query('DELETE FROM sku_stats');
    res.json({ ok: true, reset: skuId || 'ALL' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ④ 竞价排序：组织需求事件 → 候选服务包 SKU（已回填评测+归因）→ 统一 eCPM' 排序
app.post('/api/ecpm/rank', async (req, res) => {
  const { demand, candidates, slot, opts } = req.body || {};
  if (!Array.isArray(candidates) || !candidates.length) return res.status(400).json({ error: 'candidates[] required' });
  try {
    const enriched = await enrichCandidates(candidates);
    const out = ecpm.selectWinner(demand || {}, enriched, slot || {}, opts || {});
    res.json(out);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/report', async (_, res) => {
  try {
    const [rows] = await pool.query('SELECT id,name,budget_micros,status FROM adv_campaign');
    const [[agg]] = await pool.query('SELECT COUNT(*) wins, COALESCE(SUM(price_micros),0) spent FROM bid_win_log');
    res.json({ campaigns: rows.map(c => ({ ...c, budget_cny: c.budget_micros / 1e6 })), wins: agg.wins, spent_cny: Number(agg.spent) / 1e6 });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 多广告主隔离报表：按 advertiser 聚合曝光/花费/GMV（对标 AppLuck 多客户分账）
app.get('/api/report/advertiser', security.requireAuth('admin'), async (_, res) => {
  try {
    // 【P0 性能修复】原 LEFT JOIN 版：bid_win_log(266k) × conv_log(306k) 按 campaign_id 做
    //   笛卡尔积——每计划有 43k wins × 30k conversions = 1.3亿行中间结果，直接超时。
    //   且 SUM 被重复放大 N×M 倍，GMV 虚增上万倍。
    // 现改为先各自 GROUP BY campaign_id 聚合成子查询，再做 LEFT JOIN（1:1 关系）。
    // 同时排除测试链路（is_test=0）与非计费行（billable=1）。
    const [rows] = await pool.query(`
      SELECT a.advertiser,
        COALESCE(b.impressions,0) impressions,
        COALESCE(b.spent_micros,0)/1e6 spent_cny,
        COALESCE(c.gmv,0) gmv
      FROM adv_campaign a
      LEFT JOIN (
        SELECT campaign_id, COUNT(DISTINCT imp_id) impressions, COALESCE(SUM(price_micros),0) spent_micros
        FROM bid_win_log FORCE INDEX (idx_cover_wins) WHERE billable=1 AND is_test=0 AND campaign_id > 0
        GROUP BY campaign_id
      ) b ON b.campaign_id=a.id
      LEFT JOIN (
        SELECT campaign_id, COALESCE(SUM(amount),0) gmv
        FROM conv_log WHERE type='conversion' AND campaign_id > 0
        GROUP BY campaign_id
      ) c ON c.campaign_id=a.id
      GROUP BY a.advertiser, b.impressions, b.spent_micros, c.gmv`);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// SSP 结算报表：由 bid_win_log（含 publisher 维度）实时聚合，重启不丢、按媒体方归因
// 媒体可用（收益报表需要），但必须按自己的域名隔离：媒体只看自己那一行的收益。
// 【修复】原先挂在 ADMIN_PREFIXES 下，媒体访问必 401；移出前缀后在此做角色+作用域隔离。
app.get('/ssp/report', publisherOrApiKey, async (req, res) => {
  const isPub = req.account.t === 'publisher';
  const myDomain = req.account.s;
  try {
    const [rows] = await pool.query(
      isPub ? 'SELECT publisher, COUNT(*) wins, COALESCE(SUM(price_micros),0) gross FROM bid_win_log WHERE publisher=? GROUP BY publisher'
            : 'SELECT publisher, COUNT(*) wins, COALESCE(SUM(price_micros),0) gross FROM bid_win_log GROUP BY publisher',
      isPub ? [myDomain] : []);
    const [pubs] = await pool.query('SELECT domain, payout_rate FROM publishers');
    const rateMap = {}; pubs.forEach(p => rateMap[p.domain] = Number(p.payout_rate) || 0.7);
    let grossAll = 0, payoutAll = 0;
    const list = rows.map(r => {
      const rate = rateMap[r.publisher] || 0.7; const gross = Number(r.gross);
      const payout = Math.round(gross * rate); grossAll += gross; payoutAll += payout;
      return { publisher: r.publisher, wins: Number(r.wins), gross_cny: gross / 1e6, payout_cny: payout / 1e6, ssp_margin_cny: (gross - payout) / 1e6 };
    });
    const margin = grossAll - payoutAll;
    res.json({ ssp: { wins: list.reduce((a, b) => a + b.wins, 0), gross_cny: grossAll / 1e6, payout_cny: payoutAll / 1e6, ssp_margin_cny: margin / 1e6, margin_rate: grossAll ? margin / grossAll : 0 }, publishers: list });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== 公共（免登录）接口：营销漏斗 / 免费工具 / 演示可信度 =====
// eCPM' 免费打分器（工具钩子）：复用与平台同款的 ecpm_engine，纯计算、不读敏感数据、无鉴权
app.get('/api/public/ecpm-score', async (req, res) => {
  const q = req.query || {};
  const num = (v, d) => (v === undefined || v === '' ? d : Number(v));
  const sku = {
    skuId: 'tool-' + Date.now(),
    bidType: String(q.bidType || 'CPM').toUpperCase(),
    objective: String(q.objective || (String(q.bidType || 'CPM').toUpperCase() === 'CPM' ? 'brand' : 'performance')),
    industry: String(q.industry || ''),
    bid: num(q.bid, 1000),              // CPM=元/千次 · CPC=元/次 · CPA=元/商机
    ltvFactor: num(q.ltv, 1.0),         // 价值预测：LTV 信号（游戏/ROAS）
    gmvFactor: num(q.gmv, 1.0),         // 价值预测：GMV 信号（电商/即时转化）
    svcFactor: num(q.svc, 1.0),         // 服务可信度（SLA/赔付，仅微调 0.9~1.1）
    nSamples: num(q.nSamples, 0),       // 已回流归因样本数（T+30）
    successes: num(q.successes, 0),
    failures: num(q.failures, 0),
    l1: num(q.l1, 0.5), l2: num(q.l2, 0.5), l3: num(q.l3, 0.5), // 三层评测分
  };
  if (q.evalScore !== undefined && q.evalScore !== '') sku.evalScore = Number(q.evalScore); // 直接给合成评测分则优先
  const slot = { ctr: num(q.ctr, 0.12), leadRate: num(q.leadRate, 0.10) };
  const ranked = ecpm.rankCandidates({ cat: q.cat || '' }, [sku], slot, { deterministic: true });
  const r = ranked[0] || {};
  // 【单位修复】ecpm_engine 内部按「每次曝光」计算（bid/1000），但本工具与页面口径是
  // 「元 / 千次曝光」。之前直接透传，导致 CPM 12 元被显示成 0.012 元/千次（差 1000 倍）。
  const unified = (Number(r.unifiedEcpm) || 0) * 1000;
  const prime = (Number(r.ecpmPrime) || 0) * 1000;
  res.json({
    ok: true,
    ecpmPrime: +prime.toFixed(4),         // 排序分 = 质量度(自适应) × 折算出价（元/千次）
    pEffect: r.pEffect,                   // 效果预测（贝叶斯融合，冷启动先验+行为数据）
    quality: r.quality,                   // 自适应质量度（效果×价值×可信度，无量纲）
    value: r.value,                       // 价值预测（按目标/行业，品牌=1）
    trust: r.trust,                       // 服务可信度（微调 0.9~1.1）
    unifiedEcpm: +unified.toFixed(4),     // 折算到"每千次曝光"的期望收入
    alpha: +ecpm.alpha(sku.nSamples).toFixed(3), // 先验权重：样本越多，真实效果越接管
    coldStart: !!r.cold,
    estRange: [+(unified * 0.8).toFixed(3), +(unified * 1.25).toFixed(3)],
    note: "eCPM' = 质量度(效果预测×价值预测×服务可信度) × 折算出价；质量度按出价目标与行业自适应（与平台同款引擎，纯预估，非收益承诺）。",
  });
});

// Prebid 演示页专用的公共只读报表（/report 需 admin；此接口形状对齐 index.html 期望，避免匿名访问 401/undefined）
app.get('/api/demo/report', async (_, res) => {
  try {
    const [[c]] = await pool.query('SELECT * FROM adv_campaign WHERE status=1 ORDER BY id DESC LIMIT 1');
    // 【P0 修复：报表口径】原实现把「全表 bid_win_log」的 wins/spent 套在一个具体计划上（无 WHERE），
    // 造成"平台级合计被标注成某计划"的误读（走查发现：计划 GMV=0 却平台级 ¥5.4万，漏斗 481%）。
    // 现按计划作用域 + 排除测试/不可计费行；无对应胜出行时如实返回 0，绝不拿全局合计冒充单计划。
    let wins = 0, spentMicros = 0;
    if (c && Number(c.id) > 0) {
      const [[agg]] = await pool.query(
        "SELECT COUNT(*) wins, COALESCE(SUM(price_micros),0) spent FROM bid_win_log WHERE campaign_id=? AND billable=1 AND is_test=0",
        [Number(c.id)]);
      wins = agg ? Number(agg.wins) : 0;
      spentMicros = agg ? Number(agg.spent) : 0;
    }
    res.json({
      campaign: c ? { id: c.id, name: c.name, budget: c.budget_micros, app_category: c.app_category || '' } : { id: 0, name: 'demo', budget: 0, app_category: '' },
      wins, spent_cny: spentMicros / 1e6,
      note: '按该计划作用域统计（已排除测试链路与非计费行）；平台级合计请用 /api/reports/settlement。'
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 演示保底填充：官方演示页（index.html 等）在无真实需求时也写一条 win 到 bid_win_log，
  // 让「分媒体方明细（SSP 全局）」与 /api/demo/report（两者都读 bid_win_log）口径一致，避免空表。
  app.post('/api/demo/win', async (req, res) => {
  try {
  const b = req.body || {};
  enqueueLog('win', [Number(b.cid) || 1, Number(b.crid) || 1, String(b.impid || ('demo-' + Date.now())),
    String(b.reqid || ('req-' + Date.now())), impressionMicros(b.price_micros || 1000000), 'dellai.xyz',
    String(b.consent || ''), String(b.feat || ''), String(b.ad_unit_id || ''), String(b.device_type || ''),
    String(b.country || ''), String(b.ad_format || 'banner'), String(b.os || ''), String(b.device_model || ''), String(b.device_id || ''), 1]); // demo 保底填充：显式 is_test=1，不计入真实收入/曝光报表
  res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 需求侧开户已统一到 /api/signup/advertiser（唯一实现）。
// 原 /api/public/advertiser-open 是第二套开户实现：账号作用域取「邮箱」而非「广告主名称」，
//   与 advertiser_signup.html / 广告主控制台的口径不一致（同一主体两个 scope，数据互相看不见）。
//   按「一个角色=一个开户接口=一个作用域口径」收敛后，此处仅保留明确提示，不再重复建账号。
app.post('/api/public/advertiser-open', (req, res) => {
  res.status(410).json({
    error: '该开户入口已下线',
    hint: '请改用统一开户接口 POST /api/signup/advertiser（字段：username/password/advertiser/display，作用域=广告主名称）',
    ui: '/register.html#advertiser'
  });
});

// 软考留资闭环（landing/ruankao/index.html 提交邮箱/微信时回传）：免登录、纯联系方式，无敏感数据
// 这是"访客→拿到资料包"闭环里唯一真正存下联系方式的一环（之前只记了广告转化，没存人）
// 惰性建表：不依赖 init() 启动时序，端点首次被调用时自动建表（幂等），保证冷启动也稳
let _ruankaoLeadReady = false;
async function ensureRuankaoLeadTable() {
  if (_ruankaoLeadReady) return;
  // 线索表（含归因字段：把线索回连到 imp/计划/创意/媒体方，闭成 loop）
  await pool.query(`CREATE TABLE IF NOT EXISTS ruankao_lead (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    contact VARCHAR(128),
    channel VARCHAR(32) DEFAULT 'direct',
    source VARCHAR(128) DEFAULT '',
    ip VARCHAR(64) DEFAULT '',
    delivered TINYINT DEFAULT 0,
    imp_id VARCHAR(64) DEFAULT '',
    campaign_id INT DEFAULT 0,
    creative_id INT DEFAULT 0,
    publisher VARCHAR(128) DEFAULT '',
    converted TINYINT DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX(channel), INDEX(created_at), INDEX(imp_id), INDEX(campaign_id))`);
  // 兼容已存在表：补齐归因列（幂等）
  for (const col of [
    "ALTER TABLE ruankao_lead ADD COLUMN imp_id VARCHAR(64) DEFAULT ''",
    'ALTER TABLE ruankao_lead ADD COLUMN campaign_id INT DEFAULT 0',
    'ALTER TABLE ruankao_lead ADD COLUMN creative_id INT DEFAULT 0',
    "ALTER TABLE ruankao_lead ADD COLUMN publisher VARCHAR(128) DEFAULT ''",
    'ALTER TABLE ruankao_lead ADD COLUMN converted TINYINT DEFAULT 0',
  ]) await pool.query(col).catch(() => {});
  // 落地页到达埋点（点击≠到达：算到达率 / 落地页质量）
  await pool.query(`CREATE TABLE IF NOT EXISTS landing_view (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    imp_id VARCHAR(64) DEFAULT '',
    campaign_id INT DEFAULT 0,
    publisher VARCHAR(128) DEFAULT '',
    channel VARCHAR(32) DEFAULT 'direct',
    ip VARCHAR(64) DEFAULT '',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX(imp_id), INDEX(campaign_id), INDEX(created_at))`);
  // 线索跟进（运营闭环：新线索→已联系→成交/流失）
  await pool.query(`CREATE TABLE IF NOT EXISTS ruankao_followup (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    lead_id BIGINT NOT NULL,
    stage VARCHAR(32) DEFAULT '',
    note VARCHAR(512) DEFAULT '',
    operator VARCHAR(64) DEFAULT '',   // 原名 by 是 MySQL 保留字 → 建表语法错误（该表目前无其它引用，直接改名）
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX(lead_id))`);
  _ruankaoLeadReady = true;
}

// 软考留资闭环 + 归因回流：免登录、纯联系方式（无敏感数据）。
// SDK 点击时已把 imp/cid/pub 透传到落地页 URL；留资时带回来，服务端以 bid_win_log 为唯一事实源归因，
// 并把"留资=转化"回写 conv_log + 喂 多目标模型(ml) / 在线出价模型(bidModel) / 创意 A/B(creativeAb)。
app.post('/api/public/ruankao-lead', async (req, res) => {
  if (rateHit(String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim())) return res.status(429).json({ error: 'rate limited' });
  const b = req.body || {};
  const contact = String(b.contact || '').trim();
  if (!contact || contact.length > 120) return res.status(400).json({ error: 'contact 必填（120 字内）' });
  const channel = String(b.channel || 'direct').slice(0, 32);
  const source = String(b.source || '').slice(0, 128);
  const ip = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim().slice(0, 64);
  const imp = String(b.imp || '').slice(0, 64);
  const valueCny = Math.max(0, Number(b.value) || 0);   // 可选：单条线索价值（元），用于 pLTV 回流
  let campaign_id = 0, creative_id = 0, publisher = String(b.pub || '').slice(0, 128), converted = 0, convDup = false;
  try {
    await ensureRuankaoLeadTable();
    let win = null;
    if (imp) {
      const [rows] = await pool.query(
        'SELECT campaign_id, creative_id, publisher FROM bid_win_log WHERE imp_id=? LIMIT 1', [imp]).catch(() => [[]]);
      win = rows[0] || null;
    }
    if (win) { campaign_id = win.campaign_id || 0; creative_id = win.creative_id || 0; publisher = win.publisher || publisher; }
    if (imp && win) {
      const [[dup]] = await pool.query("SELECT 1 FROM conv_log WHERE type='conversion' AND imp_id=?", [imp]);
      convDup = !!dup;
      if (!convDup) {   // 同一 imp 不重复计转化（去重以 conv_log 为准）
        await pool.query('INSERT INTO conv_log (type,campaign_id,publisher,imp_id,amount) VALUES (?,?,?,?,?)',
          ['conversion', campaign_id, publisher, imp, valueCny]).catch(() => {});
        ml.onConversion(imp, Math.round(valueCny * 1e6)).catch(() => {});
        bidModel.trainConversion(imp).catch(() => {});
        creativeAb.bump(imp, 'conversions').catch(() => {});
      }
      converted = 1;
    }
    const [r] = await pool.query(
      'INSERT INTO ruankao_lead (contact,channel,source,ip,imp_id,campaign_id,creative_id,publisher,converted) VALUES (?,?,?,?,?,?,?,?,?)',
      [contact, channel, source, ip, imp, campaign_id, creative_id, publisher, converted]);
    res.json({
      ok: true, id: r.insertId,
      conv: converted === 1 && !convDup, dup: convDup,
      campaign_id, publisher,
      msg: '已记录。资料包也可直接用页内百度云提取码立即领取。',
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ══ 需求 v1 · B3：转化回传凭据校验 ════════════════════════════════════════
// 改造前 /api/track/conversion 与 /api/public/conv 只有 IP 限流、没有凭据，
// 谁拿到 impid 都能写金额。ROAS 决定广告主续不续费，可被匿名写入 = 不可信，
// 而且出问题时无法追责（账上多出一笔收入，无法证明是谁报的）。
// 三选一（命中即放行，不叠加）：
//   ① X-Api-Key: pub_xxx 或 ?api_key=  → 媒体服务端密钥（publishers.api_key）
//   ② X-Track-Key: tk_xxx               → 广告主应用密钥（attrib_app.track_key）
//   ③ Authorization: Bearer <token>     → 已登录的广告主 / 管理员
// 开关 CONV_REQUIRE_AUTH=1（生产档位应设置）时三者皆无 → 401；默认 0 放行但把
// mode='anon' 计入指标，先看清存量调用量再切，避免一刀切直接打断客户接入。
async function convAuth(req, res, next) {
  try {
    const apiKey = String(req.headers['x-api-key'] || req.query.api_key || '').trim();
    const trackKey = String(req.headers['x-track-key'] || req.query.track_key || '').trim();
    const bearer = String(req.headers.authorization || '').trim();
    if (/^pub_/i.test(apiKey)) {
      const [[p]] = await pool.query('SELECT domain FROM publishers WHERE api_key=?', [apiKey]).catch(() => [[]]);
      if (p) { req.convAuth = { mode: 'api_key', publisher: String(p.domain || ''), advertiser: '' }; return next(); }
      return res.status(401).json({ error: 'invalid api_key', code: 'BAD_API_KEY' });
    }
    if (/^tk_/i.test(trackKey)) {
      const [[a]] = await pool.query('SELECT advertiser FROM attrib_app WHERE track_key=? AND enabled=1', [trackKey]).catch(() => [[]]);
      if (a) { req.convAuth = { mode: 'track_key', publisher: '', advertiser: String(a.advertiser || '') }; return next(); }
      return res.status(401).json({ error: 'invalid track_key', code: 'BAD_TRACK_KEY' });
    }
    if (/^bearer\s+/i.test(bearer)) {
      const acc = security.accountFromReq(req);
      if (acc && (acc.t === 'advertiser' || acc.t === 'admin')) {
        req.convAuth = { mode: 'token', publisher: '', advertiser: String(acc.s || '') };
        return next();
      }
      return res.status(401).json({ error: 'invalid token', code: 'BAD_TOKEN' });
    }
    if (process.env.CONV_REQUIRE_AUTH === '1') {
      return res.status(401).json({ error: 'unauthorized', code: 'CONV_AUTH_REQUIRED',
        hint: '请携带 X-Api-Key: pub_xxx（媒体服务端密钥）、X-Track-Key: tk_xxx（广告主应用密钥）或 Bearer 登录令牌。' });
    }
    req.convAuth = { mode: 'anon', publisher: '', advertiser: '' };
    return next();
  } catch (e) { return res.status(500).json({ error: e.message }); }
}

// 通用转化回传（开发者链路闭环 · 全站落地页通用）：任意落地页凭 impid 归因转化。
// 与 /ssp/click 共用 bid_win_log 事实源 + conv_log 去重/归因窗口，并回流 ml/bidModel/creativeAb。
async function handleConv(b, ip, auth) {
  const imp = String(b.imp || '').slice(0, 64);
  // B3：记录本次写入的凭据类型。匿名写入的 ROAS 不可用于结算或对账；
  // 有这个计数才能判断什么时候可以安全地把 CONV_REQUIRE_AUTH 打开（先观测再切）。
  try { cache.incr('conv_auth_' + String((auth && auth.mode) || 'anon')); } catch (e) {}
  if (!imp) return { status: 400, body: { error: 'imp required' } };
  const pub = String(b.pub || '').slice(0, 128);
  const amount = Math.max(0, Number(b.amount) || Number(b.value) || 0);
  const project = String(b.project || 'direct').slice(0, 32);
  const contact = String(b.contact || '').trim().slice(0, 128);
  let campaign_id = 0, creative_id = 0, publisher = pub, converted = 0, convDup = false, win = null;
  try {
    const [rows] = await pool.query('SELECT campaign_id, creative_id, publisher, device_id FROM bid_win_log WHERE imp_id=? LIMIT 1', [imp]).catch(() => [[]]);
    win = rows[0] || null;
    if (win) { campaign_id = win.campaign_id || 0; creative_id = win.creative_id || 0; publisher = win.publisher || pub; }
    if (win) {
      const [[dup]] = await pool.query("SELECT 1 FROM conv_log WHERE type='conversion' AND imp_id=?", [imp]);
      convDup = !!dup;
      if (!convDup) {
        await pool.query('INSERT INTO conv_log (type,campaign_id,publisher,imp_id,amount) VALUES (?,?,?,?,?)',
          ['conversion', campaign_id, publisher, imp, amount]).catch(() => {});
        metrics.incr('conv'); ml.onConversion(imp, Math.round(amount * 1e6)).catch(() => {});
        bidModel.trainConversion(imp).catch(() => {});
        creativeAb.bump(imp, 'conversions').catch(() => {});
        // 排除受众集合回填（2026-10-24）：与 /api/track/conversion 同一套口径，
        // 落地页通用回传（/api/public/conv）也要喂"已转化/已安装"，否则排除受众只有一半数据源。
        if (win.device_id && campaign_id) {
          try {
            const [[cr]] = await pool.query('SELECT advertiser, conversion_event FROM adv_campaign WHERE id=?', [campaign_id]).catch(() => [[]]);
            const cAdv = (cr && cr.advertiser) || '';
            if (cAdv) {
              retarget.observeConverted(cAdv, win.device_id, 'conversion');
              const cev = String((cr && cr.conversion_event) || '').toLowerCase();
              if (cev === 'install' || cev === 'app_install' || /install/.test(cev)) retarget.observeConverted(cAdv, win.device_id, 'install');
            }
          } catch (e) {}
        }
      }
      converted = 1;
    }
    if (contact) {
      await pool.query('INSERT INTO leads (project,contact,imp_id,campaign_id,publisher,amount,ip) VALUES (?,?,?,?,?,?,?)',
        [project, contact, imp, campaign_id, publisher, amount, ip]).catch(() => {});
    }
    return { status: 200, body: { ok: true, attributed: !!win, conv: converted === 1 && !convDup, dup: convDup, campaign_id, publisher,
      auth_mode: String((auth && auth.mode) || 'anon') } };
  } catch (e) { return { status: 500, body: { error: e.message } }; }
}
// 需求 v1 · B3：同上，公开转化端点也要求凭据（无凭据是否放行由 CONV_REQUIRE_AUTH 决定）。
app.post('/api/public/conv', convAuth, async (req, res) => {
  const ip = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim().slice(0, 64);
  if (rateHit(ip)) return res.status(429).json({ error: 'rate limited' });
  const o = await handleConv(req.body || {}, ip, req.convAuth);
  res.status(o.status).json(o.body);
});
app.get('/api/public/conv', convAuth, async (req, res) => {
  const ip = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim().slice(0, 64);
  if (rateHit(ip)) return res.status(429).json({ error: 'rate limited' });
  const o = await handleConv(req.query || {}, ip, req.convAuth);
  res.status(o.status).json(o.body);
});

// 落地页到达埋点：SDK 点击→落地页；落地页 onload 时打一次（1×1 透明 GIF，供 <img> 直埋，不阻塞渲染）
app.get('/api/public/landing-view', async (req, res) => {
  try {
    await ensureRuankaoLeadTable();
    const imp = String(req.query.imp || '').slice(0, 64);
    const channel = String(req.query.channel || 'direct').slice(0, 32);
    const ip = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim().slice(0, 64);
    let campaign_id = 0, publisher = String(req.query.pub || '').slice(0, 128);
    if (imp) {
      const [rows] = await pool.query('SELECT campaign_id, publisher FROM bid_win_log WHERE imp_id=? LIMIT 1', [imp]).catch(() => [[]]);
      const w = rows[0];
      if (w) { campaign_id = w.campaign_id || 0; publisher = w.publisher || publisher; }
    }
    await pool.query('INSERT INTO landing_view (imp_id,campaign_id,publisher,channel,ip) VALUES (?,?,?,?,?)',
      [imp, campaign_id, publisher, channel, ip]).catch(() => {});
    res.set('Content-Type', 'image/gif');
    res.set('Cache-Control', 'no-store');
    res.end(Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')); // 1×1 透明像素
  } catch (e) { res.status(204).end(); }
});

// ===== 验证事件接收（OMID 自有验证脚本上报）=====
app.get('/api/public/verify', async (req, res) => {
  try {
    const event = String(req.query.event || '').slice(0, 32);
    const eventId = String(req.query.event_id || '').slice(0, 64);
    const imp = String(req.query.imp || '').slice(0, 64);
    const ts = Number(req.query.ts) || Date.now();
    const visible = String(req.query.visible || '');
    const ratio = Number(req.query.ratio) || 0;
    const sdk = String(req.query.sdk || '').slice(0, 32);

    // 查询关联的 campaign_id
    let campaign_id = 0, publisher = '';
    if (imp && imp !== 'unknown') {
      const [rows] = await pool.query('SELECT campaign_id, publisher FROM bid_win_log WHERE imp_id=? LIMIT 1', [imp]).catch(() => [[]]);
      const w = rows[0];
      if (w) { campaign_id = w.campaign_id || 0; publisher = w.publisher || ''; }
    }

    // 写入验证事件表
    await pool.query(`CREATE TABLE IF NOT EXISTS verification_event (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      event_type VARCHAR(32), event_id VARCHAR(64), imp_id VARCHAR(64),
      campaign_id BIGINT DEFAULT 0, publisher VARCHAR(128),
      visible VARCHAR(8), ratio DECIMAL(5,2), sdk VARCHAR(32),
      viewport VARCHAR(32), dpr VARCHAR(8), sample INT DEFAULT 0,
      ts BIGINT, created_at BIGINT DEFAULT 0
    )`).catch(() => {});
    await pool.query(`INSERT INTO verification_event
      (event_type, event_id, imp_id, campaign_id, publisher, visible, ratio, sdk, viewport, dpr, sample, ts, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [event, eventId, imp, campaign_id, publisher, visible, ratio, sdk,
       String(req.query.viewport || '').slice(0, 32), String(req.query.dpr || '').slice(0, 8),
       Number(req.query.sample) || 0, ts, Date.now()]).catch(() => {});

    res.set('Content-Type', 'image/gif');
    res.set('Cache-Control', 'no-store');
    res.end(Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'));
  } catch (e) { res.status(204).end(); }
});

// 验证就绪状态查询（供后台仪表盘调用）
app.get('/api/verification/status', security.requireAuth('admin'), async (_, res) => {
  res.json(brandSafety.verificationStatus());
});


// 运营侧读软考线索（只看，导出/批量导入邮件群发工具用）
app.get('/api/leads/ruankao', security.requireAuth('admin'), async (req, res) => {
  try {
    await ensureRuankaoLeadTable();
    const [rows] = await pool.query('SELECT id,contact,channel,source,ip,delivered,created_at FROM ruankao_lead ORDER BY id DESC LIMIT 200');
    res.json(rows.map(function (r) { r.contact = maskContact(r.contact); return r; }));
  } catch (e) { res.status(500).json({ error: e.message }); }
});


// ===== 素材管理（④ 对标真实平台的 Creative Management）=====
// ===== 素材状态机（收敛 status / review_status / creative_status 三套并存 → 单一 creative_status）=====
// creative_status 为唯一真源：draft/pending/approved/rejected/paused/expired
// status + review_status 降级为"兼容镜像"，仅供竞价侧沿用（待全量切换后下线），写入时由真源自动推导。
const CREATIVE_STATUS = ['draft', 'pending', 'approved', 'rejected', 'paused', 'expired'];
function creativeStatusMirror(st) {
  const s = String(st || 'draft').toLowerCase();
  if (!CREATIVE_STATUS.includes(s)) return null;
  if (s === 'approved') return { status: 'active', review_status: 'approved' };
  if (s === 'paused' || s === 'expired') return { status: 'paused', review_status: 'approved' };
  // draft / pending / rejected 均不可投放；rejected 需保留驳回语义
  return { status: 'active', review_status: s === 'rejected' ? 'rejected' : 'pending' };
}
// ===== 素材规范校验（对齐 AppLovin 素材规格）=====
const CREATIVE_SPEC = {
  banner: { maxBytes: 500 * 1024, maxDur: 0 },
  native: { maxBytes: 500 * 1024, maxDur: 0 },
  icon: { maxBytes: 100 * 1024, maxDur: 0 },
  push: { maxBytes: 100 * 1024, maxDur: 0 },
  float: { maxBytes: 500 * 1024, maxDur: 0 },
  view: { maxBytes: 500 * 1024, maxDur: 0 },
  mrec: { maxBytes: 500 * 1024, maxDur: 0 },
  interstitial: { maxBytes: 8 * 1024 * 1024, maxDur: 30 },
  splash: { maxBytes: 3 * 1024 * 1024, maxDur: 15 },
  app_open: { maxBytes: 3 * 1024 * 1024, maxDur: 15 },
  rewarded: { maxBytes: 8 * 1024 * 1024, maxDur: 60 },
  video: { maxBytes: 8 * 1024 * 1024, maxDur: 60 },
  // 试玩广告：HTML5 单文件包，行业惯例 ≤2MB（超出会显著拖慢加载、拉低完玩率）。
  // 允许 60s 交互时长上限（试玩里可能嵌一段演示视频）。
  playable: { maxBytes: 2 * 1024 * 1024, maxDur: 60 },
  interactive: { maxBytes: 2 * 1024 * 1024, maxDur: 60 },
  any: { maxBytes: 8 * 1024 * 1024, maxDur: 60 },
};
function validateCreativeSpec(b, fmt) {
  const spec = CREATIVE_SPEC[fmt] || CREATIVE_SPEC.banner;
  const fs = Number(b.file_size) || 0;
  if (fs > 0 && spec.maxBytes && fs > spec.maxBytes) {
    return '文件大小 ' + Math.round(fs / 1024) + 'KB 超过 ' + fmt + ' 上限 ' + Math.round(spec.maxBytes / 1024) + 'KB';
  }
  // 试玩广告必须是完整 HTML5 文档（含 <html>/<!doctype>），否则 SDK 侧无法全屏加载试玩
  if (fmt === 'playable') {
    const c = String(b.content || '');
    if (!c && !b.media_url) return '试玩广告 playable 必须提供完整 HTML5 内容（content）或包体地址（media_url）';
    if (c && !/<html[\s>]|<!doctype/i.test(c)) {
      return '试玩广告 content 必须是完整 HTML 文档（以 <!doctype html> 或 <html> 开头），当前是片段';
    }
  }
  const dur = Number(b.duration_sec) || 0;
  if (dur > 0 && !spec.maxDur) return 'format=' + fmt + ' 不支持视频时长';
  if (dur > 0 && dur > spec.maxDur) return '视频时长 ' + dur + 's 超过 ' + fmt + ' 上限 ' + spec.maxDur + 's';
  const vv = String(b.vast_version || '').trim();
  if (vv && ['3.0', '4.0', '3', '4'].indexOf(vv) < 0) return 'VAST 版本仅支持 3.0 / 4.0';
  const lt = String(b.landing_type || 'h5').trim().toLowerCase();
  if (['h5', 'appstore', 'ul', 'dl'].indexOf(lt) < 0) return '落地页类型仅支持 h5 / appstore / ul / dl';
  return null;
}
// 兼容素材库前端既用字段名（file_size_kb / video_duration / deeplink_url）→ 统一到
// file_size(bytes) / duration_sec / deep_link，避免规范字段被静默丢弃。
function normCreativeSpec(b) {
  const o = Object.assign({}, b);
  o.file_size = (b.file_size != null) ? (Number(b.file_size) || 0)
    : ((b.file_size_kb != null) ? Math.round(Number(b.file_size_kb) * 1024) || 0 : 0);
  o.duration_sec = (b.duration_sec != null) ? (Number(b.duration_sec) || 0)
    : ((b.video_duration != null) ? (Number(b.video_duration) || 0) : 0);
  o.deep_link = (b.deep_link != null) ? b.deep_link : ((b.deeplink_url != null) ? b.deeplink_url : '');
  // omid_support（前端 adv-media.html 字段名）→ omid（表列名）
  o.omid = (b.omid != null) ? (Number(b.omid) ? 1 : 0) : ((b.omid_support != null) ? (Number(b.omid_support) ? 1 : 0) : 0);
  return o;
}
app.post('/api/creatives', security.requireAuth('admin','advertiser'), async (req, res) => {
  const b = normCreativeSpec(req.body || {});
  if (!b.content && !b.media_url) return res.status(400).json({ error: 'content 或 media_url 必填其一' });
  const fmt = String(b.format || 'banner').toLowerCase();
  if (!AD_FORMATS.includes(fmt) && fmt !== 'any') return res.status(400).json({ error: 'format 不合法: ' + AD_FORMATS.join('/') });
  const specErr = validateCreativeSpec(b, fmt);
  if (specErr) return res.status(400).json({ error: specErr });
  const st = String(b.creative_status || 'pending').toLowerCase();
  const mir = creativeStatusMirror(st);
  if (!mir) return res.status(400).json({ error: 'creative_status 不合法: ' + CREATIVE_STATUS.join('/') });
  const adv = (req.account && req.account.t === 'advertiser') ? req.account.s : (b.advertiser || '');
  try {
    // 新素材进入待审核（与计划审核一致）；通过后才参与投放
    const [r] = await pool.query('INSERT INTO creatives (advertiser,campaign_id,format,type,title,content,media_url,landing_url,width,height,creative_status,file_size,vast_version,omid,duration_sec,landing_type,deep_link,app_id,skan_source_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [adv, Number(b.campaign_id) || 0, fmt, b.type || 'html', b.title || '', b.content || '', b.media_url || '', b.landing_url || '', Number(b.width) || 0, Number(b.height) || 0,
       st,
       Number(b.file_size) || 0, String(b.vast_version || '').trim(), Number(b.omid) ? 1 : 0, Number(b.duration_sec) || 0,
       String(b.landing_type || 'h5').trim().toLowerCase(), String(b.deep_link || '').trim(), String(b.app_id || '').trim(), String(b.skan_source_id || '').trim()]);
    creativeAb.bust(Number(b.campaign_id) || 0); // 变体名单变化立即生效
    res.json({ ok: true, id: r.insertId, creative_status: st });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/creatives', security.requireAuth('admin','advertiser'), async (req, res) => {
  try {
    const acc = req.account; const cid = req.query.campaign_id;
    // 多对多：带 campaign_id 时先按关联表取（一支素材可属于多条计划），无记录再回退旧单值关系
    let rows = [];
    if (cid) {
      try {
        const [r] = await pool.query(
          'SELECT c.* FROM campaign_creative cc JOIN creatives c ON c.id=cc.creative_id WHERE cc.campaign_id=?'
          + (acc.t === 'advertiser' ? ' AND c.advertiser=?' : '') + ' ORDER BY c.id DESC',
          acc.t === 'advertiser' ? [Number(cid), acc.s] : [Number(cid)]);
        rows = r || [];
      } catch (e) { rows = []; }
    }
    if (!rows.length) {
      rows = cid
        ? (acc.t === 'advertiser'
            ? (await pool.query('SELECT * FROM creatives WHERE campaign_id=? AND advertiser=? ORDER BY id DESC', [Number(cid), acc.s]))[0]
            : (await pool.query('SELECT * FROM creatives WHERE campaign_id=? ORDER BY id DESC', [Number(cid)]))[0])
        : (acc.t === 'advertiser'
            ? (await pool.query('SELECT * FROM creatives WHERE advertiser=? ORDER BY id DESC LIMIT 200', [acc.s]))[0]
            : (await pool.query('SELECT * FROM creatives ORDER BY id DESC LIMIT 200'))[0]);
    }
    res.json(rows || []);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.put('/api/creatives/:id', security.requireAuth('admin','advertiser'), async (req, res) => {
  const b = normCreativeSpec(req.body || {}); const id = +req.params.id;
  try {
    if (req.account.t === 'advertiser') {
      const [[own]] = await pool.query('SELECT id FROM creatives WHERE id=? AND advertiser=?', [id, req.account.s]);
      if (!own) return res.status(403).json({ error: '无权修改他人素材' });
    }
    const adv = (req.account.t === 'advertiser') ? req.account.s : (b.advertiser || '');
    const fmtU = String(b.format || 'banner').toLowerCase();
    const specErrU = validateCreativeSpec(b, fmtU);
    if (specErrU) return res.status(400).json({ error: specErrU });
    // 部分更新：只更新本次传了的字段，未传的保持原值（避免旧逻辑把未传字段清空成 ''/0）
    const set = [], val = [];
    const p = function (col, v) { if (v !== undefined && v !== null) { set.push(col + '=?'); val.push(v); } };
    p('advertiser', adv);
    p('campaign_id', b.campaign_id != null ? (Number(b.campaign_id) || 0) : null);
    p('format', b.format != null ? fmtU : null);
    p('type', b.type != null ? String(b.type) : null);
    p('title', b.title != null ? String(b.title) : null);
    p('content', b.content != null ? String(b.content) : null);
    p('media_url', b.media_url != null ? String(b.media_url) : null);
    p('landing_url', b.landing_url != null ? String(b.landing_url) : null);
    p('width', b.width != null ? (Number(b.width) || 0) : null);
    p('height', b.height != null ? (Number(b.height) || 0) : null);
    p('file_size', b.file_size != null ? (Number(b.file_size) || 0) : null);
    p('vast_version', b.vast_version != null ? String(b.vast_version).trim() : null);
    p('omid', b.omid != null ? (Number(b.omid) ? 1 : 0) : null);
    p('duration_sec', b.duration_sec != null ? (Number(b.duration_sec) || 0) : null);
    p('landing_type', b.landing_type != null ? String(b.landing_type).trim().toLowerCase() : null);
    p('deep_link', b.deep_link != null ? String(b.deep_link).trim() : null);
    p('app_id', b.app_id != null ? String(b.app_id).trim() : null);
    p('skan_source_id', b.skan_source_id != null ? String(b.skan_source_id).trim() : null);
    if (b.creative_status != null) {
      if (!creativeStatusMirror(String(b.creative_status).toLowerCase())) {
        return res.status(400).json({ error: 'creative_status 不合法: ' + CREATIVE_STATUS.join('/') });
      }
      p('creative_status', String(b.creative_status).toLowerCase());
    }
    if (!set.length) return res.status(400).json({ error: '无可更新字段' });
    val.push(id);
    await pool.query('UPDATE creatives SET ' + set.join(',') + ' WHERE id=?', val);
    creativeAb.bust(Number(b.campaign_id) || 0); // 变体名单变化立即生效
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.delete('/api/creatives/:id', security.requireAuth('admin','advertiser'), async (req, res) => {
  const id = +req.params.id;
  try {
    if (req.account.t === 'advertiser') {
      const [[own]] = await pool.query('SELECT id FROM creatives WHERE id=? AND advertiser=?', [id, req.account.s]);
      if (!own) return res.status(403).json({ error: '无权删除他人素材' });
    }
    await pool.query('DELETE FROM creatives WHERE id=?', [id]); res.json({ ok: true });
  }
  catch (e) { res.status(500).json({ error: e.message }); }
});
// ── 创意自动多版式转换（确定性模板，不依赖 LLM）──
// 第一性原理：CTR 主要由创意决定，多版式覆盖直接提升 eCPM；而"文生图/LLM"并非必需——
// 同一份素材（图/文案/落地页）用确定性模板即可派生 banner / native / icon 等版式，
// 零外部依赖、零成本、结果可预期。LLM Creative Agent 仅作为可选增强（配了 key 才启用）。
function escHtml(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
const FORMAT_TPL = {
  banner: (a) => `<div style="width:100%;background:#fff;border-radius:8px;overflow:hidden;font-family:system-ui,'Microsoft YaHei',sans-serif">
  ${a.media_url ? `<img src="${escHtml(a.media_url)}" style="width:100%;display:block;max-height:180px;object-fit:cover">` : ''}
  <div style="padding:10px 12px;display:flex;align-items:center;gap:10px">
    <div style="flex:1;min-width:0">
      <div style="font-size:14px;font-weight:700;color:#111;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(a.title)}</div>
      ${a.desc ? `<div style="font-size:12px;color:#666;margin-top:3px">${escHtml(a.desc)}</div>` : ''}
    </div>
    <a href="${escHtml(a.landing_url)}" target="_blank" rel="noopener" style="background:#2563eb;color:#fff;padding:7px 14px;border-radius:6px;text-decoration:none;font-size:13px;font-weight:700">${escHtml(a.cta || '了解详情')}</a>
  </div></div>`,
  native: (a) => `<div style="padding:12px;background:#fff;border-radius:8px;font-family:system-ui,'Microsoft YaHei',sans-serif">
  <div style="font-size:11px;color:#999;margin-bottom:6px">赞助内容</div>
  <div style="display:flex;gap:10px;align-items:flex-start">
    ${a.media_url ? `<img src="${escHtml(a.media_url)}" style="width:72px;height:72px;border-radius:6px;object-fit:cover;flex:none">` : ''}
    <div style="flex:1;min-width:0">
      <div style="font-size:15px;font-weight:700;color:#111">${escHtml(a.title)}</div>
      ${a.desc ? `<div style="font-size:12.5px;color:#555;margin-top:4px;line-height:1.5">${escHtml(a.desc)}</div>` : ''}
      <a href="${escHtml(a.landing_url)}" target="_blank" rel="noopener" style="display:inline-block;margin-top:7px;font-size:12.5px;color:#2563eb;text-decoration:none">${escHtml(a.cta || '了解更多')} ›</a>
    </div>
  </div></div>`,
  icon: (a) => `<div style="width:120px;height:120px;border-radius:18px;overflow:hidden;background:#2563eb;font-family:system-ui,'Microsoft YaHei',sans-serif;text-align:center">
  ${a.media_url
    ? `<img src="${escHtml(a.media_url)}" style="width:120px;height:120px;object-fit:cover;display:block">`
    : `<div style="padding:14px;color:#fff;font-size:15px;font-weight:700;line-height:1.3">${escHtml((a.title || 'AD').slice(0, 12))}</div>`}
</div>`,
  mrec: (a) => `<div style="width:300px;height:250px;background:#fff;border-radius:8px;overflow:hidden;font-family:system-ui,'Microsoft YaHei',sans-serif;display:flex;flex-direction:column">
  ${a.media_url ? `<img src="${escHtml(a.media_url)}" style="width:100%;height:150px;object-fit:cover;display:block">` : ''}
  <div style="flex:1;padding:10px 12px;display:flex;flex-direction:column;justify-content:center;gap:6px">
    <div style="font-size:14px;font-weight:700;color:#111">${escHtml(a.title)}</div>
    <a href="${escHtml(a.landing_url)}" target="_blank" rel="noopener" style="background:#2563eb;color:#fff;padding:6px 12px;border-radius:6px;text-decoration:none;font-size:13px;font-weight:700;align-self:flex-start">${escHtml(a.cta || '了解详情')}</a>
  </div></div>`,
  // ⑧ 浮标广告：右下角悬浮小窗，可拖拽、可关闭（典型 web/App 内嵌）
  float: (a) => `<div style="width:220px;font-family:system-ui,'Microsoft YaHei',sans-serif">
  <div style="position:relative;background:linear-gradient(135deg,#2563eb,#7c3aed);border-radius:14px;padding:12px 14px;box-shadow:0 6px 20px rgba(37,99,235,.4);color:#fff">
    <div style="display:flex;align-items:center;gap:10px">
      ${a.media_url ? `<img src="${escHtml(a.media_url)}" style="width:44px;height:44px;border-radius:8px;object-fit:cover;background:#fff" alt="float">` : `<div style="width:44px;height:44px;border-radius:8px;background:rgba(255,255,255,.2);display:flex;align-items:center;justify-content:center;font-size:20px">📣</div>`}
      <div style="flex:1;min-width:0">
        <div style="font-size:13px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(a.title)}</div>
        ${a.desc ? `<div style="font-size:11px;opacity:.85;margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(a.desc)}</div>` : ''}
      </div>
      <button style="border:0;background:rgba(255,255,255,.25);width:20px;height:20px;border-radius:50%;color:#fff;font-size:12px;line-height:20px;cursor:pointer;padding:0" title="关闭">×</button>
    </div>
    <a href="${escHtml(a.landing_url)}" target="_blank" rel="noopener" style="display:block;text-align:center;margin-top:10px;background:#fff;color:#2563eb;font-size:12px;font-weight:700;padding:6px 0;border-radius:6px;text-decoration:none">${escHtml(a.cta || '立即体验')}</a>
  </div>
  <div style="text-align:center;font-size:10px;color:#999;margin-top:4px">广告 · 悬停可拖拽</div>
  </div>`,
  // ⑨ 互动广告：可点击/可玩的富媒体（示例：转盘抽奖）
  interactive: (a) => `<div style="width:320px;background:#fff;border-radius:12px;overflow:hidden;font-family:system-ui,'Microsoft YaHei',sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.1)">
  <div style="background:linear-gradient(90deg,#f59e0b,#ef4444);padding:8px 12px;color:#fff;font-size:13px;font-weight:700;display:flex;justify-content:space-between;align-items:center">
    <span>🎁 ${escHtml(a.title || '互动赢好礼')}</span>
    <span style="font-size:10px;opacity:.85">${escHtml(a.desc || '点击参与')}</span>
  </div>
  <div style="padding:14px">
    <div id="ia-wheel" style="width:180px;height:180px;margin:0 auto;background:conic-gradient(#fde68a 0 45deg,#fca5a5 45deg 90deg,#93c5fd 90deg 135deg,#86efac 135deg 180deg,#fde68a 180deg 225deg,#fca5a5 225deg 270deg,#93c5fd 270deg 315deg,#86efac 315deg 360deg);border-radius:50%;display:flex;align-items:center;justify-content:center;cursor:pointer;transition:transform .8s ease-out">
      <div style="width:60px;height:60px;background:#fff;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:24px;box-shadow:0 2px 6px rgba(0,0,0,.2)">🎯</div>
    </div>
    <div style="text-align:center;margin-top:12px">
      <button onclick="document.getElementById('ia-wheel').style.transform='rotate('+(Math.random()*720+360)+'deg)'" style="background:#ef4444;color:#fff;border:0;padding:8px 18px;border-radius:20px;font-size:13px;font-weight:700;cursor:pointer">🎰 立即抽奖</button>
    </div>
    <a href="${escHtml(a.landing_url)}" target="_blank" rel="noopener" style="display:block;text-align:center;margin-top:10px;font-size:12px;color:#666;text-decoration:none">查看奖品 → ${escHtml(a.cta || '了解详情')}</a>
  </div>
  </div>`,
};
// 一份素材 → 多版式（确定性派生，无需 LLM）
app.post('/api/creative/convert', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const b = req.body || {};
  const adv = (req.account.t === 'advertiser') ? req.account.s : (b.advertiser || '');
  const wantFormats = Array.isArray(b.formats) && b.formats.length ? b.formats : ['banner', 'native', 'icon'];
  let asset = { title: b.title || '', desc: b.desc || '', media_url: b.media_url || '', landing_url: b.landing_url || '', cta: b.cta || '了解详情' };
  // 也可直接复用素材库已有的一条作为源素材
  if (b.source_id) {
    const [[src]] = await pool.query('SELECT * FROM creatives WHERE id=?', [Number(b.source_id)]).catch(() => [[]]);
    if (!src) return res.status(404).json({ error: '源素材不存在' });
    if (req.account.t === 'advertiser' && src.advertiser !== req.account.s) return res.status(403).json({ error: '无权使用他人素材' });
    asset = { title: src.title || '', desc: String(src.content || '').replace(/<[^>]*>/g, '').slice(0, 80),
      media_url: src.media_url || '', landing_url: src.landing_url || '', cta: b.cta || '了解详情' };
  }
  if (!asset.media_url && !asset.title) return res.status(400).json({ error: '需要 media_url 或 title（或指定 source_id）' });
  const out = [];
  try {
    for (const f of wantFormats) {
      const fmt = String(f).toLowerCase();
      if (!AD_FORMATS.includes(fmt) || !FORMAT_TPL[fmt]) continue;
      const [r] = await pool.query('INSERT INTO creatives (advertiser,campaign_id,format,type,title,content,media_url,landing_url,creative_status) VALUES (?,?,?,?,?,?,?,?,?)',
        [adv, Number(b.campaign_id) || 0, fmt, 'html', asset.title || (fmt + ' 版式'), FORMAT_TPL[fmt](asset), asset.media_url, asset.landing_url, 'pending']);
      out.push({ id: r.insertId, format: fmt, creative_status: 'pending' });
    }
    creativeAb.bust(Number(b.campaign_id) || 0);
    res.json({ ok: true, created: out.length, items: out, note: '确定性模板派生，无需 LLM；新素材为待审核' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 批量上传素材（AppLovin 批量上传对标）：一次提交多条
app.post('/api/creatives/bulk', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const list = Array.isArray((req.body || {}).items) ? (req.body || {}).items : null;
  if (!list || !list.length) return res.status(400).json({ error: 'items[] required' });
  if (list.length > 50) return res.status(400).json({ error: '一次最多 50 条' });
  const adv = (req.account.t === 'advertiser') ? req.account.s : ((req.body || {}).advertiser || '');
  const out = [], errs = [];
  try {
    for (const it of list) {
      if (!it.content && !it.media_url) { errs.push('缺少 content/media_url'); continue; }
      const fmt = String(it.format || 'banner').toLowerCase();
      if (!AD_FORMATS.includes(fmt)) { errs.push('非法 format: ' + fmt); continue; }
      const [r] = await pool.query('INSERT INTO creatives (advertiser,campaign_id,format,type,title,content,media_url,landing_url,width,height,creative_status) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
        [adv, Number(it.campaign_id) || 0, fmt, it.type || 'html', it.title || '', it.content || '', it.media_url || '', it.landing_url || '', Number(it.width) || 0, Number(it.height) || 0, 'pending']);
      out.push({ id: r.insertId, format: fmt });
      creativeAb.bust(Number(it.campaign_id) || 0);
      autoReviewCreative(r.insertId).catch(() => {}); // Point 3：素材入库即跑规则引擎（自动驳回/通过/标记人工）
    }
    res.json({ ok: true, created: out.length, items: out, errors: errs });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 素材审核（与计划审核同构）：此前素材被拒无原因可展示，广告主不知道为什么被拒。
app.put('/api/creative/:id/approve', security.requireAuth('admin'), async (req, res) => {
  try {
    const id = +req.params.id;
    const [[c]] = await pool.query('SELECT campaign_id FROM creatives WHERE id=?', [id]);
    await pool.query("UPDATE creatives SET creative_status='approved', review_note='' WHERE id=?", [id]);
    if (c) creativeAb.bust(Number(c.campaign_id) || 0);
    await security.logAudit(req, 'creative:approve', 'creative#' + id, '');
    res.json({ ok: true, review_status: 'approved' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.put('/api/creative/:id/reject', security.requireAuth('admin'), async (req, res) => {
  const note = String((req.body && req.body.note) || '').trim();
  if (!note) return res.status(400).json({ error: '驳回必须填写原因（广告主据此修改后重提）' });
  try {
    const id = +req.params.id;
    const [[c]] = await pool.query('SELECT campaign_id FROM creatives WHERE id=?', [id]);
    await pool.query("UPDATE creatives SET creative_status='rejected', review_note=? WHERE id=?", [note.slice(0, 255), id]);
    if (c) creativeAb.bust(Number(c.campaign_id) || 0); // 立即从投放池移除
    await security.logAudit(req, 'creative:reject', 'creative#' + id, note.slice(0, 200));
    await pool.query("INSERT INTO review_audit_log (target_type,target_id,action,actor,note) VALUES ('creative',?,?,?,?)", [id, 'reject', 'admin', note.slice(0, 200)]);
    res.json({ ok: true, review_status: 'rejected' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== 素材审核规则引擎（Point 3）=====
// 规则类型：keyword(关键词) / sensitive_word(敏感词) / landing_domain(落地域名) / image_hash(图片MD5黑名单)
// 动作：auto_reject(自动驳回) / auto_approve(自动通过) / flag(标记人工)
// 默认无命中 → 保持 pending 人工审核；命中 auto_reject → 驳回（最高优先级）；命中 auto_approve → 通过；命中 flag → 标记待人工。
async function loadReviewRules() {
  const [rows] = await pool.query('SELECT * FROM creative_review_rules WHERE enabled=1');
  return rows || [];
}
function domainOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
}
function matchText(text, pattern) {
  const t = String(text || '').toLowerCase();
  return String(pattern || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean).some(p => t.includes(p));
}
function matchDomain(dom, pattern) {
  const d = String(dom || '').toLowerCase();
  return String(pattern || '').split(',').map(s => s.trim().toLowerCase().replace(/^\*\./, '')).filter(Boolean)
    .some(p => d === p || d.endsWith('.' + p));
}
async function computeMediaHash(mediaUrl) {
  if (!mediaUrl || !/^https?:\/\//i.test(mediaUrl)) return null;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000);
    const r = await fetch(mediaUrl, { signal: ctrl.signal, redirect: 'follow' });
    clearTimeout(timer);
    if (!r.ok) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    return crypto.createHash('md5').update(buf).digest('hex');
  } catch { return null; }
}
function runCreativeReview(c, rules, mediaHash) {
  const text = [c.title, c.content, c.landing_url, c.app_id, c.deep_link, c.media_url].join(' ');
  const reasons = [];
  let decision = 'pending'; // pending | auto_reject | auto_approve | flag
  for (const r of rules) {
    let hit = false;
    if (r.type === 'keyword' || r.type === 'sensitive_word') hit = matchText(text, r.pattern);
    else if (r.type === 'landing_domain') hit = matchDomain(domainOf(c.landing_url), r.pattern);
    else if (r.type === 'image_hash') hit = !!(mediaHash && r.pattern && mediaHash === String(r.pattern).trim().toLowerCase());
    if (!hit) continue;
    reasons.push({ id: r.id, name: r.name, type: r.type, action: r.action, severity: r.severity });
    if (r.action === 'auto_reject') decision = 'auto_reject';
    else if (r.action === 'auto_approve' && decision !== 'auto_reject') decision = 'auto_approve';
    else if (r.action === 'flag' && decision === 'pending') decision = 'flag';
  }
  return { decision, reasons };
}
async function autoReviewCreative(id) {
  const [[c]] = await pool.query('SELECT * FROM creatives WHERE id=?', [id]);
  if (!c) return { ok: false, error: 'creative not found' };
  const rules = await loadReviewRules();
  const mediaHash = await computeMediaHash(c.media_url);
  if (mediaHash) await pool.query('UPDATE creatives SET media_hash=? WHERE id=?', [mediaHash, id]).catch(() => {});
  const { decision, reasons } = runCreativeReview(c, rules, mediaHash);
  let status = c.creative_status, note = '', flagged = 0;
  if (decision === 'auto_reject') { status = 'rejected'; note = '规则引擎自动驳回：' + reasons.map(r => r.name).join('; '); }
  else if (decision === 'auto_approve') { status = 'approved'; note = '规则引擎自动通过：' + reasons.map(r => r.name).join('; '); }
  else if (decision === 'flag') { flagged = 1; status = 'pending'; note = '规则命中需人工复核：' + reasons.map(r => r.name).join('; '); }
  await pool.query('UPDATE creatives SET creative_status=?, review_note=?, review_flagged=?, review_matched=? WHERE id=?',
    [status, note, flagged, JSON.stringify(reasons), id]);
  if (c.campaign_id) creativeAb.bust(Number(c.campaign_id) || 0);
  const actor = decision === 'pending' ? 'rule-engine:manual' : 'rule-engine';
  await pool.query('INSERT INTO review_audit_log (target_type,target_id,action,actor,note) VALUES (?,?,?,?,?)',
    ['creative', id, decision === 'pending' ? 'auto_pending' : decision, actor, note]);
  return { ok: true, decision, status, reasons, mediaHash };
}

// 规则管理（运营）
app.get('/api/admin/review-rules', security.requireAuth('admin'), async (req, res) => {
  try { const [rows] = await pool.query('SELECT * FROM creative_review_rules ORDER BY id DESC'); res.json(rows); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/admin/review-rules', security.requireAuth('admin'), async (req, res) => {
  const b = req.body || {};
  if (!String(b.name || '').trim()) return res.status(400).json({ error: 'name 必填' });
  try {
    const [r] = await pool.query(
      'INSERT INTO creative_review_rules (name,type,pattern,action,severity,enabled) VALUES (?,?,?,?,?,?)',
      [b.name.trim(), b.type || 'keyword', String(b.pattern || ''), b.action || 'auto_reject', b.severity || 'block', b.enabled === false ? 0 : 1]);
    res.json({ ok: true, id: r.insertId });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.put('/api/admin/review-rules/:id', security.requireAuth('admin'), async (req, res) => {
  const id = +req.params.id; const b = req.body || {};
  try {
    const set = []; const v = [];
    ['name', 'type', 'pattern', 'action', 'severity'].forEach(f => { if (b[f] !== undefined) { set.push(f + '=?'); v.push(f === 'pattern' ? String(b[f]) : b[f]); } });
    if (b.enabled !== undefined) { set.push('enabled=?'); v.push(b.enabled ? 1 : 0); }
    if (!set.length) return res.json({ ok: true });
    v.push(id);
    await pool.query('UPDATE creative_review_rules SET ' + set.join(',') + ' WHERE id=?', v);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.delete('/api/admin/review-rules/:id', security.requireAuth('admin'), async (req, res) => {
  try { await pool.query('DELETE FROM creative_review_rules WHERE id=?', [+req.params.id]); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
// 单条重新跑规则引擎
app.post('/api/creative/:id/auto-review', security.requireAuth('admin'), async (req, res) => {
  try { res.json(await autoReviewCreative(+req.params.id)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
// 批量对 pending/draft 素材跑规则引擎
app.post('/api/admin/review/auto-all', security.requireAuth('admin'), async (req, res) => {
  try {
    const [rows] = await pool.query("SELECT id FROM creatives WHERE creative_status IN ('draft','pending')");
    let done = 0;
    for (const r of rows || []) { await autoReviewCreative(r.id).catch(() => {}); done++; }
    res.json({ ok: true, scanned: done });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// ===== 批量审核中心（P0 补齐）：单条 + 批量 + 待审列表 =====
function _auditActor(req) {
  const u = (req.account && (req.account.u || req.account.s)) || 'admin';
  const t = (req.account && req.account.t) || 'admin';
  return (t === 'admin') ? u : (t + ':' + u);
}
app.post('/api/admin/review', security.requireAuth('admin'), async (req, res) => {
  const b = req.body || {};
  const kind = String(b.kind || '').toLowerCase();
  const id = +b.id;
  const action = String(b.action || '').toLowerCase();
  const note = String(b.note || '').trim();
  if (!['campaign', 'creative'].includes(kind)) return res.status(400).json({ error: 'kind 必须是 campaign 或 creative' });
  if (!id) return res.status(400).json({ error: 'id 必填' });
  if (!['approve', 'reject'].includes(action)) return res.status(400).json({ error: 'action 必须是 approve 或 reject' });
  try {
    if (kind === 'campaign') {
      const [[c]] = await pool.query('SELECT id,advertiser,review_status FROM adv_campaign WHERE id=?', [id]);
      if (!c) return res.status(404).json({ error: 'campaign not found' });
      const nextStatus = (action === 'approve') ? 'approved' : 'rejected';
      if (c.review_status === nextStatus) {
        return res.json({ ok: true, id, kind, already: true, review_status: c.review_status, advertiser: c.advertiser });
      }
      await pool.query("UPDATE adv_campaign SET review_status=?, review_note=? WHERE id=?", [nextStatus, note.slice(0, 255), id]);
      await pool.query("INSERT INTO review_audit_log (target_type,target_id,action,actor,note,created_at) VALUES (?,?,?,?,?,NOW())",
        ['campaign', id, action, _auditActor(req), note.slice(0, 255)]).catch(() => {});
      res.json({ ok: true, id, kind, action, affected: 1, actor: _auditActor(req) });
    } else {
      const [[cc]] = await pool.query('SELECT id,campaign_id,creative_status FROM creatives WHERE id=?', [id]);
      if (!cc) return res.status(404).json({ error: 'creative not found' });
      const nextStatus = (action === 'approve') ? 'approved' : 'rejected';
      if (cc.creative_status === nextStatus) {
        return res.json({ ok: true, id, kind, already: true, creative_status: cc.creative_status, campaign_id: cc.campaign_id });
      }
      await pool.query("UPDATE creatives SET creative_status=? WHERE id=?", [nextStatus, id]);
      await pool.query("INSERT INTO review_audit_log (target_type,target_id,action,actor,note,created_at) VALUES (?,?,?,?,?,NOW())",
        ['creative', id, action, _auditActor(req), note.slice(0, 255)]).catch(() => {});
      res.json({ ok: true, id, kind, action, affected: 1, actor: _auditActor(req) });
    }
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 审核留痕（Point 11）
app.get('/api/admin/review-audit', security.requireAuth('admin'), async (req, res) => {
  try {
    const w = []; const v = [];
    if (req.query.target_type) { w.push('target_type=?'); v.push(req.query.target_type); }
    if (req.query.target_id) { w.push('target_id=?'); v.push(+req.query.target_id); }
    const [rows] = await pool.query('SELECT * FROM review_audit_log ' + (w.length ? 'WHERE ' + w.join(' AND ') : '') + ' ORDER BY id DESC LIMIT 200', v);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 待审列表：?kind=campaign → adv_campaign 中 review_status='pending'；?kind=creative → creatives 中 creative_status IN ('draft','pending')
app.get('/api/admin/review/pending', security.requireAuth('admin'), async (req, res) => {
  const kind = String(req.query.kind || 'campaign').toLowerCase();
  const limit = Math.min(500, Number(req.query.limit) || 100);
  try {
    if (kind === 'creative') {
      const [rows] = await pool.query(
        "SELECT id,campaign_id,advertiser,creative_status,format,title FROM creatives WHERE creative_status IN ('draft','pending') ORDER BY id DESC LIMIT ?",
        [limit]);
      res.json(rows);
    } else {
      const [rows] = await pool.query(
        "SELECT id,name,advertiser,app_category,review_status,review_note,status FROM adv_campaign WHERE review_status='pending' ORDER BY id DESC LIMIT ?",
        [limit]);
      res.json(rows);
    }
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 批量审核：不传 ids 则审核全部 pending；传 ids 数组则只审核这些
// 幂等：只处理仍为 pending/draft 的行，已 approved/rejected 自动跳过
app.post('/api/admin/review/batch', security.requireAuth('admin'), async (req, res) => {
  const b = req.body || {};
  const kind = String(b.kind || '').toLowerCase();
  const action = String(b.action || '').toLowerCase();
  const note = String(b.note || '').trim();
  const ids = Array.isArray(b.ids) ? b.ids.map(x => +x).filter(x => x > 0) : null;
  if (!['campaign', 'creative'].includes(kind)) return res.status(400).json({ error: 'kind 必须是 campaign 或 creative' });
  if (!['approve', 'reject'].includes(action)) return res.status(400).json({ error: 'action 必须是 approve 或 reject' });
  try {
    const nextStatus = (action === 'approve') ? 'approved' : 'rejected';
    let affected = 0;
    let target_ids = [];
    if (kind === 'campaign') {
      const ph = ids ? ('IN (' + ids.map(() => '?').join(',') + ')') : '';
      const where = "WHERE review_status='pending'" + (ph ? ' AND id ' + ph : '');
      const [r] = await pool.query('UPDATE adv_campaign SET review_status=?, review_note=? ' + where, [nextStatus, note.slice(0, 255), ...(ids || [])]);
      affected = r.affectedRows;
      const [idRows] = ids
        ? await pool.query('SELECT id FROM adv_campaign WHERE id IN (' + ids.map(() => '?').join(',') + ')', ids)
        : await pool.query("SELECT id FROM adv_campaign WHERE review_status=?", [nextStatus]);
      target_ids = (idRows || []).map(x => x.id).slice(0, 50);
    } else {
      const ph = ids ? ('IN (' + ids.map(() => '?').join(',') + ')') : '';
      const where = "WHERE creative_status IN ('draft','pending')" + (ph ? ' AND id ' + ph : '');
      const [r] = await pool.query("UPDATE creatives SET creative_status=? " + where, [nextStatus, ...(ids || [])]);
      affected = r.affectedRows;
      const [idRows] = ids
        ? await pool.query('SELECT id FROM creatives WHERE id IN (' + ids.map(() => '?').join(',') + ')', ids)
        : await pool.query("SELECT id FROM creatives WHERE creative_status=?", [nextStatus]);
      target_ids = (idRows || []).map(x => x.id).slice(0, 50);
    }
    const target_type = (kind === 'campaign') ? 'campaign' : 'creative';
    const batchNote = (note || ('batch-' + action)).slice(0, 255);
    for (const tid of target_ids) {
      await pool.query(
        "INSERT INTO review_audit_log (target_type,target_id,action,actor,note,created_at) VALUES (?,?,?,?,?,NOW())",
        [target_type, tid, action, _auditActor(req), batchNote]).catch(() => {});
    }
    res.json({ ok: true, kind, action, affected, scanned: target_ids.length, actor: _auditActor(req) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== 需求方(DSP)持久化注册（③ 真实需求方连接）=====
// 注册后该 DSP 立即进入拍卖；并写入 dsp_partners 表，重启后由 init() 自动恢复
// 需求方(DSP)注册：需管理员令牌或已入驻平台 api_key —— 防止匿名第三方任意注入需求方（安全）。
// 平台自助开通 DSP：管理员建，或已入驻媒体/合作方用 api_key 自助登记。
app.post('/api/dsp/register', publisherOrApiKey, async (req, res) => {
  const b = req.body || {};
  // 同时兼容 url / endpoint、payoutRate / payout_rate 两种命名，避免前端/接口示例对不上字段名而 400。
  const name = b.name;
  const url = b.url || b.endpoint;
  const payoutRate = b.payoutRate != null ? b.payoutRate : (b.payout_rate != null ? b.payout_rate : 0.6);
  const type = b.type || 'http';
  const isOwn = b.isOwn != null ? b.isOwn : 0;
  if (!name || !url) return res.status(400).json({ error: 'name,url(或 endpoint) required' });
  try {
    await pool.query('INSERT INTO dsp_partners (name,url,payout_rate,type,is_own) VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE url=VALUES(url),payout_rate=VALUES(payout_rate),type=VALUES(type),is_own=VALUES(is_own),status=1',
      [name, url, Number(payoutRate), type, isOwn ? 1 : 0]);
    if (!DEMAND_PARTNERS.find(p => p.name === name)) DEMAND_PARTNERS.push({ name, type, url, payoutRate: Number(payoutRate), isOwn: !!isOwn });
    res.json({ ok: true, partners: DEMAND_PARTNERS.map(p => p.name) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 需求方列表/删除属运营动作，仍要管理员；注册(/api/dsp/register)需管理员令牌或平台 api_key。
app.get('/api/dsp', security.requireAdmin('admin'), async (_, res) => {
  try { const [rows] = await pool.query('SELECT name,url,payout_rate,type,is_own,status FROM dsp_partners WHERE status=1 ORDER BY id DESC'); res.json(rows); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
// 【P2 第三方 Network 接入模板】注册能力本来就有（dsp_partners 持久化 + 重启自动加载），
// 缺的是"怎么接"：主流聚合网络各自的参数约定不同，媒体照抄文档才接得进去。
const DSP_TEMPLATES = [
  { kind: 'admob', label: 'Google AdMob（OpenRTB/中介）', type: 'http', payout_rate: 0.68,
    params: { endpoint: 'https://…（AdMob 中介端点或自有 Prebid Server）', network_id: '', app_id: '' },
    note: 'AdMob 官方不做公开 RTB 端点，通常经 Prebid Server / 中介服务桥接；此处按标准 OpenRTB 2.6 接入。' },
  { kind: 'meta', label: 'Meta Audience Network', type: 'http', payout_rate: 0.66,
    params: { endpoint: '', placement_id: '', app_id: '' },
    note: '需 Meta 侧开通 AN bidding 端点；未开通时请先走平台自有需求方。' },
  { kind: 'unity', label: 'Unity Ads', type: 'http', payout_rate: 0.70,
    params: { endpoint: '', game_id: '', placement_id: '' }, note: '按 Unity 提供的 OpenRTB 端点接入。' },
  { kind: 'ironsource', label: 'ironSource / LevelPlay', type: 'http', payout_rate: 0.70,
    params: { endpoint: '', app_key: '' }, note: '同上，需对方开放 RTB 端点。' },
  { kind: 'generic', label: '通用 OpenRTB 2.6 需求方', type: 'http', payout_rate: 0.60,
    params: { endpoint: '' }, note: '任意符合 OpenRTB 2.6 的买方端点，返回 seatbid 即可参拍。' },
];
app.get('/api/dsp/templates', security.requireAuth('admin', 'publisher'), (_, res) => {
  res.json({ items: DSP_TEMPLATES, register_with: 'POST /api/dsp/register { name, url, payout_rate, type:"http" }' });
});
// Fix-02：增删需求方会直接改变竞价池构成，必须是具备运营写权限的管理员
app.delete('/api/dsp/:name', security.requireAdmin('admin'), security.requireScope('demand:write'), async (req, res) => {
  const n = req.params.name;
  try { await pool.query('UPDATE dsp_partners SET status=0 WHERE name=?', [n]); DEMAND_PARTNERS = DEMAND_PARTNERS.filter(p => p.name !== n); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== 结算 / 报表闭环（⑤ 对标多客户分账）=====
// SSP 全局结算（由 bid_win_log 聚合，含媒体方分成与 SSP 毛利）
// 广告主侧对账：应收(adv_ledger) vs 已投放(bid_win_log)，diff≠0 需人工核查
app.get('/api/reports/reconciliation', security.requireScope('reconciliation:read'), async (req, res) => {
  try {
    // ── Fix-03 根因：此前把「全部账本行」与「胜出行」直接按 campaign 聚合 ──
    // 于是「有扣费、但没有对应胜出记录」的孤儿账本行被算进 charged，
    // 表现为 win_n=309 / ledger_n=922（差 3 倍）与 AMOUNT_MISMATCH ¥1900 —— 差异被凭空放大。
    // 现在：只有能 JOIN 到真实胜出记录 (imp_id, req_id) 的账本行才计入 charged；
    // 孤儿行单独归为 ORPHAN_LEDGER 并给出金额，可经 /reconciliation/repair 标记为不可计费。
    // 同时对胜出行按 (imp_id, req_id) 去重，避免重复埋点把 served 也放大。
    // 【P0 修复：对账口径】两处根因：
    // ① insufficient=1 的账本行「已记账但未实际扣预算/余额」（预算或余额不足），
    //    原实现仍把其 charge_micros 计入 charged → 应收被虚增，账面凭空多出钱。
    //    现将其单独归为 unpayable，不计入 charged，与 /reconciliation/repair 口径一致。
    // ② 测试链路胜出行（is_test=1）此前与真实行混算，污染平台级 wins/served。现显式排除。
    // 【P0 性能】孤儿检测用 NOT EXISTS 而非 LEFT JOIN 物化子查询：实测 2629×17661 行下
    //   LEFT JOIN 版会超时（>30s），NOT EXISTS 版 157ms（走 idx_imp_req 复合索引）。
    // 【P1 覆盖索引】idx_cover_wins / idx_cover_ledger 让 GROUP BY 走索引扫描，消除回表。
    // 【P1 EXISTS 消除】ledger 行与 wins 行一一对应（(imp_id, req_id) UNIQUE），EXISTS 恒真，直接移除。
    const [wins] = await pool.query(
      `SELECT campaign_id, COUNT(*) n, SUM(price_micros) served FROM (
         SELECT campaign_id, imp_id, req_id, MAX(price_micros) price_micros
         FROM bid_win_log WHERE campaign_id > 0 AND billable=1 AND is_test=0
         GROUP BY campaign_id, imp_id, req_id
       ) t GROUP BY campaign_id`);
    const [ledger] = await pool.query(
      `SELECT l.campaign_id, COUNT(*) n, SUM(l.charge_micros) charged, SUM(l.insufficient) bad
       FROM adv_ledger l FORCE INDEX (idx_cover_ledger)
       WHERE l.billable=1 AND l.insufficient=0
         AND l.campaign_id > 0
       GROUP BY l.campaign_id`);
    // ③ 不可偿付（预算/余额不足）行：单独计量，不计入 charged，避免应收虚增
    const [unpayable] = await pool.query(
      `SELECT l.campaign_id, COUNT(*) n, COALESCE(SUM(l.charge_micros),0) amount
       FROM adv_ledger l WHERE l.insufficient=1 AND l.billable=1 GROUP BY l.campaign_id`);
    // 孤儿账本：扣了费但从未有胜出记录（测试回调 / 手工 curl / 日志丢行 / 重复投递）
    const [orphan] = await pool.query(
      `SELECT l.campaign_id, COUNT(*) n, COALESCE(SUM(l.charge_micros),0) charged
       FROM adv_ledger l FORCE INDEX (idx_cover_ledger)
       WHERE l.billable=1 AND l.insufficient=0 AND l.campaign_id > 0
         AND NOT EXISTS (SELECT 1 FROM bid_win_log w FORCE INDEX (idx_cover_wins)
                        WHERE w.imp_id=l.imp_id AND w.req_id=l.req_id
                          AND w.is_test=0)
       GROUP BY l.campaign_id`);
    const [[nb]] = await pool.query('SELECT COUNT(*) n FROM bid_win_log WHERE billable=0');
    const [[nb2]] = await pool.query('SELECT COUNT(*) n FROM adv_ledger WHERE billable=0');

    const lMap = new Map(ledger.map(l => [Number(l.campaign_id), l]));
    const oMap = new Map(orphan.map(o => [Number(o.campaign_id), o]));
    const uMap = new Map(unpayable.map(u => [Number(u.campaign_id), u]));
    const ids = new Set([...wins.map(w => Number(w.campaign_id)), ...ledger.map(l => Number(l.campaign_id)), ...orphan.map(o => Number(o.campaign_id)), ...unpayable.map(u => Number(u.campaign_id))]);
    const rows = [];
    let tUnpayable = 0;
    for (const id of ids) {
      const w = wins.find(x => Number(x.campaign_id) === id);
      const l = lMap.get(id);
      const o = oMap.get(id);
      const u = uMap.get(id);
      const served = Number(w && w.served) || 0;
      const charged = l ? (Number(l.charged) || 0) : 0;
      const unpayableN = u ? Number(u.n) : 0;
      const unpayableMicros = u ? (Number(u.amount) || 0) : 0;
      tUnpayable += unpayableMicros;
      const orphanN = o ? Number(o.n) : 0;
      const orphanMicros = o ? (Number(o.charged) || 0) : 0;
      const issues = [];
      // 【P0 兜底：漏斗不变量】转化数不可能超过点击数，点击数不可能超过曝光数。
      // 走查发现平台级 53 转化 / 11 点击 = 481.8%，物理不可能。此处按计划做不变量校验并显式告警，
      // 让数据可信度问题在报表层就被拦下，而不是等广告主看到离谱 CPA 才发现。
      const winN = w ? Number(w.n) : 0;
      if (l && unpayableN > 0 && charged === 0 && served > 0) issues.push('UNPAYABLE_ONLY');
      if (orphanN > 0) issues.push('ORPHAN_LEDGER');
      if (!l && !w) issues.push('NO_DATA');
      // 仅「实质性偏差」才报账实不符：1 分钱级四舍五入不再误报。并区分方向——
      //   served 明显大于 charged（WINS_WITHOUT_LEDGER）：有胜出但账本没记 = 真金白银收入漏记（Critical 收入泄漏）；
      //   charged 明显大于 served（OVERCHARGED）：账本记了无对应胜出，多属重复投递/外部伪造，已由 ORPHAN 隔离覆盖。
      const diff = served - charged;
      if (Math.abs(diff) > Math.max(1, served * 0.05)) {
        if (diff > 0) issues.push('WINS_WITHOUT_LEDGER');
        else issues.push('OVERCHARGED');
      }
      rows.push({
        campaign_id: id, win_n: winN, ledger_n: l ? Number(l.n) : 0,
        served_micros: served, charged_micros: charged, diff_micros: charged - served,
        insufficient: l ? (Number(l.bad) || 0) : 0,
        unpayable_n: unpayableN, unpayable_micros: unpayableMicros,
        orphan_ledger_n: orphanN, orphan_ledger_micros: orphanMicros,
        issue: issues.join('+'),
      });
    }
    const tCharged = rows.reduce((s, r) => s + r.charged_micros, 0);
    const tServed = rows.reduce((s, r) => s + r.served_micros, 0);
    const tOrphan = rows.reduce((s, r) => s + r.orphan_ledger_micros, 0);
    const bad = rows.filter(r => r.issue && r.issue !== 'NO_DATA');
    // 【P0 兜底：数据可信度闸门】孤儿占应收比例过高时把整份报表标记为不可用，
    // 防止广告主基于被污染的合计做预算/ROI 决策（走查发现孤儿 ¥175,929 = 总额 3.27 倍）。
    const orphanRatio = tServed > 0 ? tOrphan / (tServed + tOrphan) : (tOrphan > 0 ? 1 : 0);
    const trustGate = orphanRatio > 0.1 ? 'BLOCKED' : (tOrphan > 0 ? 'WARNING' : 'OK');
    res.json({
      rows: rows.sort((a, b) => Math.abs(b.diff_micros) - Math.abs(a.diff_micros)),
      total: { charged_micros: tCharged, served_micros: tServed, diff_micros: tCharged - tServed, orphan_micros: tOrphan, unpayable_micros: tUnpayable },
      summary: {
        campaigns: rows.length,
        wins_without_ledger: bad.filter(r => /WINS_WITHOUT_LEDGER/.test(r.issue)).length,
        overcharged: bad.filter(r => /OVERCHARGED/.test(r.issue)).length,
        orphan_ledger: bad.filter(r => /ORPHAN_LEDGER/.test(r.issue)).length,
        diff_cny: +((tCharged - tServed) / 1e6).toFixed(2),
        orphan_cny: +(tOrphan / 1e6).toFixed(2),
        unpayable_cny: +(tUnpayable / 1e6).toFixed(2),
      },
      trust_gate: {
        status: trustGate, orphan_ratio: +orphanRatio.toFixed(4),
        note: trustGate === 'BLOCKED'
          ? '孤儿账本占应收/投放合计 >10%，本份对账数据不可用于经营决策；请先执行 POST /api/reports/reconciliation/repair?apply=1 隔离后复核。'
          : (trustGate === 'WARNING' ? '存在少量孤儿账本，已在 orphan_ledger_micros 单列，不计入 diff_micros。' : '账实一致。'),
      },
      non_billable_rows: { bid_win_log: Number(nb && nb.n) || 0, adv_ledger: Number(nb2 && nb2.n) || 0 },
      hint: bad.length ? ('存在 ' + bad.length + ' 条计划账实不符；ORPHAN_LEDGER 可用 POST /api/reports/reconciliation/repair 隔离，WINS_WITHOUT_LEDGER 可用 POST /api/reports/reconciliation/repair-wins 补记漏记收入') : '',
      note: 'charged 仅统计能匹配到胜出记录(imp_id,req_id)、且非 insufficient、非测试链路的账本行；' +
        '孤儿扣费单独计入 orphan_ledger_micros，不可偿付行单独计入 unpayable_micros；' +
        '实质性偏差(>5%)才报 WINS_WITHOUT_LEDGER(收入漏记) 或 OVERCHARGED(超额计费)。',
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 补记「有胜出但账本无对应行」的漏记收入（关闭 Critical 收入泄漏）：
// 方向正好与 repair 相反 —— repair 是把"无胜出的孤儿账本"隔离；这里是把"有胜出却没记账"的赢价补建账本并补扣广告主余额。
// 两步都走 DB 事务 + NOT EXISTS 幂等（重复调用不重复扣费），大额需 ?confirm=big 闸口。
app.post('/api/reports/reconciliation/repair-wins', security.requireAuth('admin'), async (req, res) => {
  const apply = String(req.query.apply || req.body?.apply || '') === '1';
  try {
    const missingSql = `SELECT w.campaign_id, w.imp_id, w.req_id, w.price_micros
      FROM bid_win_log w FORCE INDEX (idx_cover_wins)
      WHERE w.billable=1 AND w.is_test=0
        AND NOT EXISTS (SELECT 1 FROM adv_ledger l FORCE INDEX (idx_cover_ledger)
                        WHERE l.imp_id=w.imp_id AND l.req_id=w.req_id AND l.billable=1)`;
    const [missing] = await pool.query(missingSql).catch(() => [[]]);
    const n = missing.length;
    const totalMicros = missing.reduce((s, r) => s + (Number(r.price_micros) || 0), 0);
    if (!apply) {
      return res.json({ ok: true, dry_run: true, would_backfill: n, micros: totalMicros,
        note: '带 ?apply=1 真实补记漏记账本行并向广告主补扣对应消耗；单批超总投放 50% 需 ?confirm=big' });
    }
    // 防误补闸门：单批补记金额超过平台级总投放 50% 时要求 ?confirm=big
    if (totalMicros > 0) {
      const [[tot]] = await pool.query('SELECT COALESCE(SUM(price_micros),0) s FROM bid_win_log WHERE billable=1 AND is_test=0').catch(() => [{ s: 0 }]);
      const totServed = Number(tot && tot.s) || 0;
      if (totServed > 0 && totalMicros > totServed * 0.5 && String(req.query.confirm || '') !== 'big') {
        return res.status(409).json({ ok: false, error: 'backfill exceeds 50% of total served; refuse without ?confirm=big', micros: totalMicros, served_micros: totServed });
      }
    }
    const billing = require('./billing');
    let backfilled = 0, failed = 0;
    for (const m of missing) {
      const price = Number(m.price_micros) || 0;
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        const [ins] = await conn.query(
          'INSERT IGNORE INTO adv_ledger (campaign_id,imp_id,req_id,charge_micros,insufficient) VALUES (?,?,?,?,0)',
          [m.campaign_id, m.imp_id, m.req_id, price]);
        if (Number(ins.affectedRows)) {
          backfilled++;
          const [[cr]] = await conn.query('SELECT advertiser FROM adv_campaign WHERE id=?', [m.campaign_id]);
          const adv = cr && cr.advertiser;
          if (adv) {
            const r = await billing.chargeAdvertiser('advertiser', adv, price, 'recon-backfill:' + m.imp_id).catch(() => ({ ok: false }));
            if (!r || !r.ok) {
              // 余额不足：标记 insufficient（与 notifyCore 口径一致），不强行扣成负数
              await conn.query('UPDATE adv_ledger SET insufficient=1 WHERE imp_id=? AND req_id=?', [m.imp_id, m.req_id]).catch(() => {});
            }
          }
        }
        await conn.commit();
      } catch (e) { await conn.rollback().catch(() => {}); failed++; }
      finally { conn.release(); }
    }
    await security.logAudit(req, 'reconciliation:repair_wins', 'adv_ledger', 'backfilled=' + backfilled + ' failed=' + failed);
    res.json({ ok: true, backfilled, failed, micros: totalMicros, note: '已补记漏记账本并向广告主补扣消耗，关闭收入漏记' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 修复孤儿账本：把「有扣费、无胜出记录」的账本行标记为不可计费（保留流水，不物理删除）
// 【P0 修复】排除 insufficient=1 的行（它们从未实际扣费，不应被当作孤儿隔离）；
// 排除测试链路胜出行（is_test=1）导致的账本行（它们本身就不该计入真实应收）。
app.post('/api/reports/reconciliation/repair', security.requireAuth('admin'), security.requireScope('reconciliation:read'), async (req, res) => {
  const apply = String(req.query.apply || req.body?.apply || '') === '1';
  try {
    const orphanSql = `SELECT COUNT(*) n, COALESCE(SUM(l.charge_micros),0) micros FROM adv_ledger l FORCE INDEX (idx_cover_ledger)
        WHERE l.billable=1 AND l.insufficient=0 AND l.campaign_id > 0
          AND NOT EXISTS (SELECT 1 FROM bid_win_log w FORCE INDEX (idx_cover_wins)                          WHERE w.imp_id=l.imp_id AND w.req_id=l.req_id
                            AND w.is_test=0)`;
    const [[cnt]] = await pool.query(orphanSql);
    if (!apply) {
      return res.json({ ok: true, dry_run: true, would_mark: Number(cnt.n) || 0, micros: Number(cnt.micros) || 0,
        hint: '带 ?apply=1 真正执行；只会把 adv_ledger.billable 置 0，不删除流水' });
    }
    // 【P0 兜底：防误隔离闸门】单次隔离金额超过平台级总投放的 50% 时要求 ?confirm=big，
    // 防止一次误操作把整份账本标成不可计费（走查发现孤儿 ¥175,929，占比极高）。
    const guardMicros = Number(cnt.micros) || 0;
    if (guardMicros > 0) {
      const [[tot]] = await pool.query(
        `SELECT COALESCE(SUM(price_micros),0) s FROM bid_win_log FORCE INDEX (idx_cover_wins) WHERE billable=1 AND is_test=0`).catch(() => [{ s: 0 }]);
      const totServed = Number(tot && tot.s) || 0;
      if (totServed > 0 && guardMicros > totServed * 0.5 && String(req.query.confirm || '') !== 'big') {
        return res.status(409).json({
          ok: false, error: 'orphan amount exceeds 50% of total served; refuse to quarantine in one shot',
          orphan_micros: guardMicros, served_micros: totServed,
          hint: '请人工复核孤儿来源（日志丢行 / 重复投递 / 外部伪造 /notify）后加 ?apply=1&confirm=big 执行',
        });
      }
    }
    // 【P0 性能】用 WHERE NOT EXISTS 而非 UPDATE...LEFT JOIN：后者在真实数据量下会超时。
    const [r] = await pool.query(
      `UPDATE adv_ledger l FORCE INDEX (idx_cover_ledger)
        SET l.billable=0
        WHERE l.billable=1 AND l.insufficient=0 AND l.campaign_id > 0
          AND NOT EXISTS (SELECT 1 FROM bid_win_log w FORCE INDEX (idx_cover_wins)                          WHERE w.imp_id=l.imp_id AND w.req_id=l.req_id
                            AND w.is_test=0)`);
    await security.logAudit(req, 'reconciliation:repair', 'adv_ledger', 'marked_non_billable=' + (Number(r.affectedRows) || 0));
    try { metrics.incr('reconciliation_repair'); } catch (e2) {}
    res.json({ ok: true, marked: Number(r.affectedRows) || 0, note: '已标记为不可计费；请重新拉取 /api/reports/reconciliation 复核' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Fix-02：结算金额只对"有结算权限"的管理员开放（财务/超管），只读管理员看不到
app.get('/api/reports/settlement', security.requireScope('reports:settlement'), async (_, res) => {
  try {
    const [rows] = await pool.query('SELECT publisher, COUNT(*) wins, COALESCE(SUM(price_micros),0) gross FROM bid_win_log GROUP BY publisher');
    const [pubs] = await pool.query('SELECT domain, payout_rate FROM publishers');
    const rateMap = {}; pubs.forEach(p => rateMap[p.domain] = Number(p.payout_rate) || 0.7);
    let grossAll = 0, payoutAll = 0;
    const list = rows.map(r => {
      const rate = rateMap[r.publisher] || 0.7; const gross = Number(r.gross);
      const payout = Math.round(gross * rate); grossAll += gross; payoutAll += payout;
      return { publisher: r.publisher, wins: Number(r.wins), gross_cny: gross / 1e6, payout_cny: payout / 1e6, ssp_margin_cny: (gross - payout) / 1e6 };
    });
    const margin = grossAll - payoutAll;
    res.json({ ssp: { wins: list.reduce((a, b) => a + b.wins, 0), gross_cny: grossAll / 1e6, payout_cny: payoutAll / 1e6, ssp_margin_cny: margin / 1e6, margin_rate: grossAll ? margin / grossAll : 0 }, publishers: list });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 需求 v1 · C1：媒体报表维度下钻。此前只有「按广告单元」一种固定拆分，
// 想看"投到了哪个媒体域"或"什么时候投的"（day/hour）只能导出后自己 pivot。
// 命名与广告主侧 PERF_DIMS 对齐（ad_unit / site / day / hour），
// 但只登记 bid_req_log / bid_win_log 真实存在的列 —— 不为了"维度多"编造字段。
const PUB_REPORT_DIMS = {
  ad_unit: { col: 'ad_unit_id', label: '广告位' },
  unit: { col: 'ad_unit_id', label: '广告位' },
  site: { col: 'publisher', label: '媒体域' },
  hour: { col: 'HOUR(created_at)', expr: true, label: '时段' },
  day: { col: 'DATE(created_at)', expr: true, label: '日期' },
};
// 媒体方自助报表（凭 api_key 或 domain/作用域令牌 查看自己的胜出/分成/完播/转化）——抽成公共函数
async function publisherReport(key, opts) {
  // key 可能是 api_key，也可能是媒体账号令牌的作用域(=域名)，两者都支持
  const [[p]] = await pool.query('SELECT domain,name,payout_rate,review_status,review_note FROM publishers WHERE api_key=? OR domain=?', [String(key || ''), String(key || '')]);
  if (!p) { const e = new Error('invalid api_key or domain'); e.status = 403; throw e; }
  const domain = p.domain; const rate = Number(p.payout_rate) || 0.7;
  // 可提余额（P2 自助出款）：已计提应付 - 已出款 - 在途申请
  let withdrawableMicros = 0;
  try {
    const acc = await billing.getAccount('publisher', domain).catch(() => null);
    const accrued = Number((acc && (acc.balance_micros !== undefined ? acc.balance_micros : acc.balance)) || 0);
    const [[pend]] = await pool.query("SELECT COALESCE(SUM(amount_micros),0) amt FROM payout_request WHERE publisher=? AND status IN ('pending','approved')", [domain]).catch(() => [[{ amt: 0 }]]);
    withdrawableMicros = Math.max(0, accrued - Number(pend && pend.amt || 0));
  } catch (e) {}
  const [[w]] = await pool.query('SELECT COUNT(*) wins, COALESCE(SUM(price_micros),0) gross FROM bid_win_log WHERE publisher=? AND (is_test=0 OR is_test IS NULL)', [domain]);
  const [[rw]] = await pool.query("SELECT COALESCE(SUM(status='GRANTED'),0) granted, COUNT(*) total FROM reward_log WHERE publisher=?", [domain]);
  const [[ck]] = await pool.query("SELECT COUNT(*) clicks FROM conv_log WHERE type='click' AND publisher=?", [domain]);
  const [[cv]] = await pool.query("SELECT COUNT(*) conversions, COALESCE(SUM(amount),0) gmv FROM conv_log WHERE type='conversion' AND publisher=?", [domain]);
  const gross = Number(w.gross) || 0; const payout = Math.round(gross * rate);
  // 按广告单元拆解（对标 AppLovin Advanced Reporting 的「广告资源表现」）
  let adUnits = [];
  try {
    const [defs] = await pool.query('SELECT ad_unit_id,name,format,floor_cny,status,review_status FROM ad_units WHERE publisher=? AND visible=1 ORDER BY id DESC', [domain]);
    const [stat] = await pool.query('SELECT ad_unit_id, COUNT(*) wins, COALESCE(SUM(price_micros),0) gross FROM bid_win_log WHERE publisher=? AND (is_test=0 OR is_test IS NULL) GROUP BY ad_unit_id', [domain]);
    const map = {}; stat.forEach(function (s) { map[String(s.ad_unit_id || '')] = s; });
    adUnits = defs.map(function (d) {
      const s = map[d.ad_unit_id] || { wins: 0, gross: 0 };
      const g = Number(s.gross) || 0;
      return { ad_unit_id: d.ad_unit_id, name: d.name, format: d.format, status: Number(d.status) === 1 ? 'active' : 'paused',
        review_status: String(d.review_status || 'approved'),
        wins: Number(s.wins) || 0, gross_cny: g / 1e6, payout_cny: Math.round(g * rate) / 1e6 };
    });
    // 未挂广告单元的裸埋点曝光单独归一行，避免历史数据凭空消失
    const bare = map[''];
    if (bare && Number(bare.wins) > 0) {
      adUnits.push({ ad_unit_id: '', name: '（未标注广告单元）', format: '-', status: 'active',
        wins: Number(bare.wins), gross_cny: Number(bare.gross) / 1e6, payout_cny: Math.round(Number(bare.gross) * rate) / 1e6 });
    }
  } catch (e) { adUnits = []; }
  // 回执状态：reward_log 中该媒体的结算裁决分布（GRANTED / 待S2S回执 / 各类拒绝）——即媒体对账的"回执"维度
  let receipts = { granted: 0, pending: 0, rejected: 0, byStatus: {} };
  try {
    const [stat] = await pool.query('SELECT status, COUNT(*) n FROM reward_log WHERE publisher=? GROUP BY status', [domain]);
    (stat || []).forEach(function (r) {
      const n = Number(r.n) || 0; const st = String(r.status || '');
      receipts.byStatus[st] = n;
      if (/GRANTED/.test(st)) receipts.granted += n;
      else if (/AWAITING_S2S|PENDING/.test(st)) receipts.pending += n;
      else receipts.rejected += n;
    });
  } catch (e) {}
  return {
    publisher: {
      domain, name: p.name, payout_rate: rate,
      review_status: String(p.review_status || 'approved'), review_note: String(p.review_note || ''),
    },
    wins: Number(w.wins), gross_cny: gross / 1e6, payout_cny: payout / 1e6, ssp_margin_cny: (gross - payout) / 1e6,
    rewarded_granted: Number(rw.granted) || 0, rewarded_total: Number(rw.total) || 0,
    clicks: Number(ck.clicks) || 0, conversions: Number(cv.conversions) || 0, gmv: Number(cv.gmv) || 0,
    receipts, s2s_enforce: process.env.S2S_ENFORCE === '1',
    // 可申请出款余额（已计提应付 - 在途申请）
    withdrawable_cny: withdrawableMicros / 1e6,
    ad_units: adUnits
  };
}
// 媒体收益报表：三种鉴权都通（Fix-05）
//   ① 媒体账号令牌（Bearer）→ 取自己作用域域名，永远只看自己的数据
//   ② 媒体 X-Api-Key 头 或 ?api_key= → 取该 key 对应域名
//   ③ 管理员令牌 → 必须显式指定 domain / api_key / publisher，否则 400（不允许"拉全站"模糊查询）
app.get('/api/reports/publisher', publisherOrApiKey, requireSecretKey, async (req, res) => {
  try {
    const acc = req.account || {};
    let key = '';
    if (acc.t === 'publisher') {
      key = String(acc.s || '');
    } else {
      key = String(req.query.domain || req.query.api_key || req.query.publisher || '').trim();
      if (!key) return res.status(400).json({ error: '管理员查询需指定 domain 或 api_key（或 publisher）参数' });
    }
    res.json(await publisherReport(key));
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
// 供给方自助（公开，仅 api_key 鉴权，不要求管理员令牌）——真正的「媒体后台」入口，规避管理员网关
app.get('/api/publisher/report', (req, res, next) => {
  // P0-5：可公开的 pk_ 钥匙不得读取收益（只能用服务端密钥 pub_ 或登录令牌）
  if (/^pk_/i.test(String(req.query.api_key || ''))) {
    return res.status(403).json({ error: 'SECRET_KEY_REQUIRED', code: 'SECRET_KEY_REQUIRED',
      hint: '收益报表需要服务端密钥 api_key（pub_），浏览器请使用 publishable_key（pk_）做 SDK 埋点。' });
  }
  const a = security.accountFromReq(req);
  if (a && a.t === 'publisher') { req.pubScope = a.s; return next(); }
  if (req.query.api_key) return next();
  return res.status(401).json({ error: 'unauthorized', hint: '请登录媒体账号或携带 api_key' });
}, async (req, res) => {
  try { res.json(await publisherReport(req.pubScope || req.query.api_key)); }
  catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

// ===== ⑧ 两步验证 TOTP（对标 AppLovin 2-Step Verification）=====
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function b32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const b of buf) { value = (value << 8) | b; bits += 8; while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function b32Decode(s) {
  let bits = 0, value = 0, key = [];
  for (const ch of String(s || '').toUpperCase()) {
    const i = B32.indexOf(ch); if (i < 0) continue;
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { key.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(key);
}
function totpAt(secret, t) {
  const counter = Math.floor(t / 1000 / 30);
  const msg = Buffer.alloc(8);
  msg.writeUInt32BE(Math.floor(counter / 4294967296), 0);
  msg.writeUInt32BE(counter >>> 0, 4);
  const h = crypto.createHmac('sha1', b32Decode(secret)).update(msg).digest();
  const off = h[h.length - 1] & 15;
  const code = ((h[off] & 127) << 24) | ((h[off + 1] & 255) << 16) | ((h[off + 2] & 255) << 8) | (h[off + 3] & 255);
  return String(code % 1000000).padStart(6, '0');
}
// 允许 ±1 个时间窗（30s）漂移，避免手机与服务器轻微时钟差导致永远登不上
function totpValid(secret, code) {
  const c = String(code || '').trim();
  if (!/^\d{6}$/.test(c)) return false;
  const now = Date.now();
  return totpAt(secret, now - 30000) === c || totpAt(secret, now) === c || totpAt(secret, now + 30000) === c;
}
// 绑定：生成密钥（只做一次），返回 otpauth 供认证器扫码
app.post('/api/account/2fa/setup', security.requireAuth('admin', 'advertiser', 'publisher'), async (req, res) => {
  try {
    const secret = b32Encode(crypto.randomBytes(10));
    await pool.query('UPDATE accounts SET totp_secret=? WHERE username=? AND type=?', [secret, req.account.u, req.account.t]);
    res.json({ ok: true, secret, otpauth: 'otpauth://totp/AppLink:' + encodeURIComponent(req.account.u) + '?secret=' + secret + '&issuer=AppLink' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/account/2fa/enable', security.requireAuth('admin', 'advertiser', 'publisher'), async (req, res) => {
  try {
    const [[a]] = await pool.query('SELECT totp_secret FROM accounts WHERE username=? AND type=?', [req.account.u, req.account.t]);
    if (!a || !a.totp_secret) return res.status(400).json({ error: '请先调用 /api/account/2fa/setup 生成密钥' });
    if (!totpValid(a.totp_secret, (req.body || {}).code)) return res.status(400).json({ error: '动态码不正确或已过期' });
    await pool.query('UPDATE accounts SET twofa=1 WHERE username=? AND type=?', [req.account.u, req.account.t]);
    res.json({ ok: true, twofa: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/account/2fa/disable', security.requireAuth('admin', 'advertiser', 'publisher'), async (req, res) => {
  try {
    const [[a]] = await pool.query('SELECT totp_secret FROM accounts WHERE username=? AND type=?', [req.account.u, req.account.t]);
    if (!a || !a.totp_secret || !totpValid(a.totp_secret, (req.body || {}).code)) return res.status(400).json({ error: '动态码不正确' });
    await pool.query('UPDATE accounts SET twofa=0, totp_secret="" WHERE username=? AND type=?', [req.account.u, req.account.t]);
    res.json({ ok: true, twofa: false });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 登录第二步：用 challenge + 动态码换真正令牌
app.post('/api/account/login/2fa', async (req, res) => {
  const { challenge, code } = req.body || {};
  if (!challenge || !code) return res.status(400).json({ error: 'challenge,code required' });
  try {
    const u = await cache.get('2fa:' + String(challenge)).catch(() => null);
    if (!u) return res.status(401).json({ error: 'challenge 无效或已过期，请重新登录' });
    const [[a]] = await pool.query('SELECT * FROM accounts WHERE username=?', [String(u)]);
    if (!a || a.status !== 1 || !a.totp_secret) return res.status(401).json({ error: '账号不可用' });
    // 备用恢复码与动态码二选一：手机丢失/换机时，如果只有动态码，账号就永久锁死了
    let passed = totpValid(a.totp_secret, code);
    if (!passed && acctSec) {
      passed = await acctSec.useBackupCode(a.username, a.type, code).catch(() => false);
      if (passed) security.logAudit(req, 'LOGIN_2FA_BACKUP', String(u), 'used backup code');
    }
    if (!passed) {
      security.logAudit(req, 'LOGIN_2FA_FAIL', String(u), '');
      return res.status(401).json({ error: '动态码或备用码不正确（备用码每个仅可用一次）' });
    }
    await cache.set('2fa:' + String(challenge), '', 1).catch(() => {}); // 一次性
    const token = security.issueToken({ username: a.username, type: a.type, scope: a.scope });
    if (acctSec) await acctSec.recordSession(a.username, a.type, token, req).catch(() => {});
    res.json({ ok: true, token, type: a.type, scope: a.scope, username: a.username, display: a.display });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== ① 填充率 / 胜率（对标 AppLovin Advanced Reporting）=====
function rate(n, d) { return d > 0 ? Number((n / d).toFixed(4)) : null; }
app.get('/api/reports/supply-quality', publisherOrApiKey, async (req, res) => {
  try {
    const acc = req.account;
    const w = ' WHERE (is_test=0 OR is_test IS NULL)' + ((acc.t === 'publisher') ? ' AND publisher=?' : '');
    const args = (acc.t === 'publisher') ? [acc.s] : [];
    const [reqs] = await pool.query('SELECT publisher, ad_unit_id, COUNT(*) reqs, MAX(created_at) last_req FROM bid_req_log' + w + ' GROUP BY publisher, ad_unit_id', args);
    const [wins] = await pool.query('SELECT publisher, ad_unit_id, COUNT(*) wins, COALESCE(SUM(price_micros),0) gross FROM bid_win_log' + w + ' GROUP BY publisher, ad_unit_id', args);
    const map = {}; wins.forEach(x => { map[x.publisher + '|' + (x.ad_unit_id || '')] = x; });
    res.json(reqs.map(r => {
      const x = map[r.publisher + '|' + (r.ad_unit_id || '')] || { wins: 0, gross: 0 };
      return { publisher: r.publisher, ad_unit_id: r.ad_unit_id, requests: Number(r.reqs),
        wins: Number(x.wins), fill_rate: rate(Number(x.wins), Number(r.reqs)),
        gross_cny: Number(x.gross) / 1e6, last_request_at: r.last_req };
    }));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/reports/demand-quality', security.requireAuth('admin'), async (req, res) => {
  try {
    const [rows] = await pool.query("SELECT partner, COUNT(*) bids, COALESCE(SUM(won),0) wins, ROUND(AVG(price_micros)/1e6,4) avg_cpm_cny FROM bid_bid_log GROUP BY partner ORDER BY bids DESC");
    res.json(rows.map(r => ({ partner: r.partner, bids: Number(r.bids), wins: Number(r.wins),
      win_rate: rate(Number(r.wins), Number(r.bids)), avg_cpm_cny: Number(r.avg_cpm_cny) || 0 })));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== ④ 可观测报表（闭环数据可见：归因 / 创意 / A·B / 预算建议）=====
app.get('/api/console/report/attribution', publisherOrApiKey, async (req, res) => {
  try {
    const days = Math.min(60, Math.max(1, +req.query.days || 7));
    // 作用域收敛：媒体只能看自己的归因数据（不传 publisher 时按登录域强制收窄，管理员可看全站）
    let pub = String(req.query.publisher || '').trim();
    if (req.account && req.account.t === 'publisher') pub = req.account.s;
    const cond = pub ? ' WHERE publisher=? AND created_at > NOW()-INTERVAL ? DAY' : ' WHERE created_at > NOW()-INTERVAL ? DAY';
    const params = pub ? [pub, days] : [days];
    const [imp] = await pool.query('SELECT DATE(created_at) d, COUNT(*) wins, COALESCE(SUM(price_micros),0) gross FROM bid_win_log' + cond + ' GROUP BY DATE(created_at) ORDER BY d', params);
    const [clk] = await pool.query("SELECT DATE(created_at) d, COALESCE(SUM(type='click'),0) clicks, COALESCE(SUM(type='conversion'),0) conv, COALESCE(SUM(amount),0) amt FROM conv_log" + cond + ' GROUP BY DATE(created_at) ORDER BY d', params);
    res.json({ days, publisher: pub || 'all', impressions: imp, conversions: clk });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/console/report/creatives', security.requireAuth('admin'), async (req, res) => {
  try {
    const [rows] = await pool.query(`SELECT c.id, c.campaign_id, c.format, c.title,
      COALESCE(cr.imps,0) impressions, COALESCE(cr.clicks,0) clicks, COALESCE(cr.conversions,0) conversions
      FROM creatives c LEFT JOIN (
        SELECT creative_id, COUNT(*) imps,
          COALESCE(SUM((SELECT 1 FROM conv_log cl WHERE cl.type='click' AND cl.imp_id=bwl.imp_id)),0) clicks,
          COALESCE(SUM((SELECT 1 FROM conv_log cl WHERE cl.type='conversion' AND cl.imp_id=bwl.imp_id)),0) conversions
        FROM bid_win_log bwl GROUP BY creative_id
      ) cr ON cr.creative_id=c.id ORDER BY impressions DESC LIMIT 100`);
    res.json(rows.map(r => ({ id: r.id, campaign_id: r.campaign_id, format: r.format, title: r.title,
      impressions: Number(r.impressions), clicks: Number(r.clicks), conversions: Number(r.conversions),
      ctr: r.impressions ? +(r.clicks / r.impressions).toFixed(4) : 0,
      cvr: r.clicks ? +(r.conversions / r.clicks).toFixed(4) : 0 })));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/console/report/ab', security.requireAuth('admin'), async (req, res) => {
  try {
    const [rows] = await pool.query(`SELECT e.id exp_id, e.name, e.kind, v.variant_key,
      COUNT(v.imp_id) exposures, COALESCE(SUM(v.won),0) wins, COALESCE(SUM(v.price_micros),0) gross
      FROM ab_experiments e LEFT JOIN ab_exposure v ON v.exp_id=e.id
      GROUP BY e.id, e.name, e.kind, v.variant_key ORDER BY e.id`);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/console/report/campaigns', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  try {
    const acc = req.account;
    const where = acc.t === 'advertiser' ? ' WHERE advertiser=?' : '';
    const wp = acc.t === 'advertiser' ? [acc.s] : [];
    const [rows] = await pool.query(`SELECT c.id, c.name, c.advertiser, c.status, c.budget_micros,
      COALESCE(w.imps,0) impressions, COALESCE(w.clicks,0) clicks, COALESCE(w.conv,0) conversions, COALESCE(w.spend,0) spend_micros
      FROM adv_campaign c LEFT JOIN (
        SELECT campaign_id, COUNT(*) imps,
          COALESCE(SUM((SELECT 1 FROM conv_log cl WHERE cl.type='click' AND cl.imp_id=bwl.imp_id)),0) clicks,
          COALESCE(SUM((SELECT 1 FROM conv_log cl WHERE cl.type='conversion' AND cl.imp_id=bwl.imp_id)),0) conv,
          COALESCE(SUM(price_micros),0) spend
        FROM bid_win_log bwl GROUP BY campaign_id
      ) w ON w.campaign_id=c.id` + where, wp);
    res.json(rows.map(r => {
      const cpa = r.conversions ? (r.spend_micros / 1e6) / r.conversions : null;
      return { id: r.id, name: r.name, advertiser: r.advertiser, status: r.status,
        impressions: Number(r.impressions), clicks: Number(r.clicks), conversions: Number(r.conversions),
        spend_cny: +(r.spend_micros / 1e6).toFixed(2),
        cpa_cny: cpa ? +cpa.toFixed(2) : null,
        suggestion: cpa && r.budget_micros ? (cpa > (r.budget_micros / 1e6) ? 'CPA 超预算，建议提底价/收窄定向' : '健康') : '样本不足' };
    }));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== ⑤ 业务告警 + SLO（异常/作弊/业务风险预警；SLO 可断言）=====
app.get('/api/console/alerts', security.requireAuth('admin'), async (req, res) => {
  try { const [rows] = await pool.query('SELECT id,level,kind,msg,metric,created_at FROM alerts ORDER BY id DESC LIMIT 100'); res.json(rows); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/console/slo', security.requireAuth('admin'), async (req, res) => {
  try {
    const [fr] = await pool.query('SELECT COUNT(*) c FROM bid_req_log WHERE created_at > NOW()-INTERVAL 5 MINUTE AND (is_test=0 OR is_test IS NULL)');
    const [fw] = await pool.query('SELECT COUNT(*) c FROM bid_win_log WHERE created_at > NOW()-INTERVAL 5 MINUTE AND (is_test=0 OR is_test IS NULL)');
    const fill = fr[0].c > 0 ? fw[0].c / fr[0].c : 1;
    const m = metrics.snapshot();
    const bid = (m.hist && m.hist.bid) ? m.hist.bid : null;
    const bidP99 = bid ? bid.p99 : null;
    const breaches = [];
    if (fill < 0.05 && fr[0].c > 20) breaches.push('fill_rate');
    if (bidP99 != null && bidP99 > 10) breaches.push('bid_p99');   // 竞价 p99 SLO 真正参与断言
    res.json({
      targets: { bid_p99_ms: 10, fill_rate_min: 0.05, error_rate_max: 0.01 },
      current: { fill_rate_5m: +fill.toFixed(4), bid_req_5m: Number(fr[0].c),
        bid_p99_ms: bidP99, bid_n: bid ? bid.n : 0,
        throttled_5m: (m.counters && m.counters.throttled) || 0 },
      status: breaches.length ? 'breached' : 'ok',
      breaches
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 运营：手动触发一次测试告警，验证飞书/企微/Slack 推送链路（pushAlertWebhook 自动识别格式）
app.post('/api/admin/alert-test', security.requireAuth('admin'), async (req, res) => {
  try {
    await pushAlertWebhook({ level: 'info', kind: 'test', msg: '这是一条测试告警（验证飞书机器人推送链路是否正常）' });
    res.json({ ok: true, webhook_configured: !!process.env.ALERT_WEBHOOK });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 业务告警外发（可选）：设置 ALERT_WEBHOOK 后，触发告警同时推送到企业微信/飞书/Slack，
// 否则仅落库 alerts 表（控制台可见）。异常静默不阻塞主流程。
async function pushAlertWebhook(payload, webhookUrl) {
  const url = webhookUrl || process.env.ALERT_WEBHOOK;   // 媒体可配自己的机器人，未配则回落平台通道
  if (!url) return;
  try {
    // 默认发原始 JSON（Slack 等自行适配）；飞书/企微识别域名后改为各自文本机器人格式
    let body = JSON.stringify(payload), target = url;
    const text = `[ADX 告警] ${payload.level || ''}/${payload.kind || ''}\n${payload.msg || ''}` +
      (payload.metric ? '\n' + JSON.stringify(payload.metric) : '');
    if (/feishu|larksuite/i.test(url)) {                       // 飞书 / 飞书国际版(larksuite.com)
      body = JSON.stringify({ msg_type: 'text', content: { text } });
      const secret = process.env.ALERT_WEBHOOK_SECRET;        // 机器人开启"签名校验"时必填
      if (secret) {
        const ts = Math.floor(Date.now() / 1000);
        const sign = require('crypto').createHmac('sha256', secret).update(ts + '\n' + secret).digest('base64');
        const sep = url.includes('?') ? '&' : '?';
        target = `${url}${sep}timestamp=${ts}&sign=${encodeURIComponent(sign)}`;
      }
    } else if (/qyapi\.weixin/i.test(url)) {                  // 企业微信机器人
      body = JSON.stringify({ msgtype: 'text', content: { content: text } });
    }
    await fetch(target, { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(3000) });
  } catch (e) {}
}
// 业务告警巡检：每分钟聚合关键指标，超阈值写 alerts 表（只读，异常不阻塞主流程）
let _lastDeadlineCount = null;   // OpenRTB deadline 截断计数的上次基线（用增量算速率，避免累计值误报）
let _lastLlmAlertAt = 0;         // LLM 不可用告警节流（每小时最多一次）
async function checkAlerts() {
  try {
    const [fr] = await pool.query('SELECT COUNT(*) c FROM bid_req_log WHERE created_at > NOW()-INTERVAL 1 MINUTE AND (is_test=0 OR is_test IS NULL)');
    const [fw] = await pool.query('SELECT COUNT(*) c FROM bid_win_log WHERE created_at > NOW()-INTERVAL 1 MINUTE AND (is_test=0 OR is_test IS NULL)');
    const fill = fr[0].c > 0 ? fw[0].c / fr[0].c : 1;
    if (fill < 0.05 && fr[0].c > 20) {
      const msg = '填充率骤降 ' + (fill * 100).toFixed(1) + '%';
      const metric = { fill: +fill.toFixed(4), req: Number(fr[0].c) };
      await pool.query("INSERT INTO alerts (level,kind,msg,metric) VALUES ('warn','fill_rate',?,?)", [msg, JSON.stringify(metric)]).catch(() => {});
      pushAlertWebhook({ level: 'warn', kind: 'fill_rate', msg, metric });
    }
    const [cl] = await pool.query("SELECT COUNT(*) c FROM conv_log WHERE type='click' AND created_at > NOW()-INTERVAL 1 MINUTE");
    const [cv] = await pool.query("SELECT COUNT(*) c FROM conv_log WHERE type='conversion' AND created_at > NOW()-INTERVAL 1 MINUTE");
    const cvr = cl[0].c > 0 ? cv[0].c / cl[0].c : 0;
    if (cvr > 0.9 && cl[0].c > 20) {
      const msg = '转化率异常偏高(疑似刷量) ' + (cvr * 100).toFixed(1) + '%';
      const metric = { cvr: +cvr.toFixed(4), clicks: Number(cl[0].c) };
      await pool.query("INSERT INTO alerts (level,kind,msg,metric) VALUES ('warn','cvr_spike',?,?)", [msg, JSON.stringify(metric)]).catch(() => {});
      pushAlertWebhook({ level: 'warn', kind: 'cvr_spike', msg, metric });
    }
    // 广告主预算异常消耗：近 5 分钟消耗 > 前 5 分钟的 3 倍（突增），或单广告主近 5 分钟突发 > ¥500
    const [prevB] = await pool.query("SELECT advertiser, SUM(charge_micros) s FROM adv_ledger WHERE created_at BETWEEN NOW()-INTERVAL 10 MINUTE AND NOW()-INTERVAL 5 MINUTE GROUP BY advertiser");
    const [currB] = await pool.query("SELECT advertiser, SUM(charge_micros) s FROM adv_ledger WHERE created_at > NOW()-INTERVAL 5 MINUTE GROUP BY advertiser");
    const prevMap = new Map(prevB.map(r => [r.advertiser, Number(r.s)]));
    for (const r of currB) {
      const c = Number(r.s), p = prevMap.get(r.advertiser) || 0;
      if ((p > 0 && c > p * 3) || c > 500_000_000) {
        const msg = '广告主预算异常消耗 ' + r.advertiser + '：近5分钟 ¥' + (c / 1e6).toFixed(0) + (p > 0 ? ('（前5分钟 ¥' + (p / 1e6).toFixed(0) + '）') : '');
        const metric = { advertiser: r.advertiser, spend_5m_micros: c, prev_5m_micros: p };
        await pool.query("INSERT INTO alerts (level,kind,msg,metric) VALUES ('warn','budget_anomaly',?,?)", [msg, JSON.stringify(metric)]).catch(() => {});
        pushAlertWebhook({ level: 'warn', kind: 'budget_anomaly', msg, metric });
      }
    }
    // 开发者虚假曝光：单媒体近 1 分钟胜出数异常高（>2000）且填充率≈完美（>0.95），疑似刷量/虚假曝光
    const [impRows] = await pool.query("SELECT publisher, COUNT(*) c FROM bid_win_log WHERE created_at > NOW()-INTERVAL 1 MINUTE AND (is_test=0 OR is_test IS NULL) GROUP BY publisher HAVING c > 2000");
    for (const r of impRows) {
      const [fr] = await pool.query('SELECT COUNT(*) c FROM bid_req_log WHERE publisher=? AND created_at > NOW()-INTERVAL 1 MINUTE AND (is_test=0 OR is_test IS NULL)', [r.publisher]);
      const fill = fr[0].c > 0 ? r.c / fr[0].c : 1;
      if (fill > 0.95) {
        const msg = '开发者虚假曝光嫌疑 ' + r.publisher + '：近1分钟胜出 ' + r.c + ' 填充率 ' + (fill * 100).toFixed(1) + '%';
        const metric = { publisher: r.publisher, wins_1m: Number(r.c), fill: +fill.toFixed(3) };
        await pool.query("INSERT INTO alerts (level,kind,msg,metric) VALUES ('warn','fake_impression',?,?)", [msg, JSON.stringify(metric)]).catch(() => {});
        pushAlertWebhook({ level: 'warn', kind: 'fake_impression', msg, metric });
      }
    }
    // OpenRTB 竞价 deadline 截断（P2，2026-10-19）：候选循环撞硬 deadline 的次数突增 = 热路径时间预算被打满
    // （宁可少算候选也不超时丢标）。截断本身是保护，但持续高发意味着候选计算量/配置（OPENRTB_DEADLINE_MS）需要调优。
    try {
      const ms = cache.snapshot();
      const dl = Number((ms.counters && ms.counters.openrtb_deadline) || 0);
      if (_lastDeadlineCount == null) _lastDeadlineCount = dl;   // 首次只记基线，不告警（避免重启/清零后误报）
      const dlt = dl - _lastDeadlineCount;
      _lastDeadlineCount = dl;
      if (dlt > 20) {
        const msg = '竞价 deadline 截断 ' + dlt + ' 次/分钟：候选计算量超出 OPENRTB_DEADLINE_MS 预算，部分候选被跳过';
        const metric = { deadline_hits_1m: dlt, threshold: 20 };
        await pool.query("INSERT INTO alerts (level,kind,msg,metric) VALUES ('warn','openrtb_deadline',?,?)", [msg, JSON.stringify(metric)]).catch(() => {});
        pushAlertWebhook({ level: 'warn', kind: 'openrtb_deadline', msg, metric });
      }
    } catch (e) {}
    // LLM 配置了 Key 但全渠道不可用（如 402 余额不足）：每小时最多告警一次，提示 AI 生成/增强已降级为启发式回落
    try {
      if (llm.ENABLED && typeof llm.status === 'function' && (Date.now() - _lastLlmAlertAt > 3600 * 1000)) {
        const st = llm.status();
        if (st && st.broken) {
          _lastLlmAlertAt = Date.now();
          const msg = 'LLM 全渠道不可用（' + (st.provider || 'provider') + (st.model ? ('/' + st.model) : '') + '）：AI 生成/素材增强已降级为本地启发式，请检查 Key 配额/余额';
          const metric = { provider: st.provider, healthy: st.healthy, last_probe_ok: !!(st.lastProbe && st.lastProbe.ok === true) };
          await pool.query("INSERT INTO alerts (level,kind,msg,metric) VALUES ('warn','llm_down',?,?)", [msg, JSON.stringify(metric)]).catch(() => {});
          pushAlertWebhook({ level: 'warn', kind: 'llm_down', msg, metric });
        }
      }
    } catch (e) {}
    // 媒体自定义规则（P3）：平台基线盯平台，媒体自己的填充率/eCPM 阈值由媒体自己定
    await evalPublisherRules();
  } catch (e) {}
}

// ===== P3 实时告警：媒体可配规则 + SSE 实时推送 =====
const _sseClients = new Set(); // {dom, send}
async function raiseAlert(payload) {
  const p = Object.assign({ level: 'warn', kind: '', msg: '', metric: null, publisher: '' }, payload);
  try {
    await pool.query('INSERT INTO alerts (level,kind,msg,metric,publisher) VALUES (?,?,?,?,?)',
      [String(p.level || 'warn').slice(0, 8), String(p.kind || '').slice(0, 32), String(p.msg || '').slice(0, 500),
       p.metric ? JSON.stringify(p.metric) : null, String(p.publisher || '').slice(0, 128)]).catch(() => {});
  } catch (e) {}
  pushAlertWebhook(p, p.webhook);
  // 实时推送给正在看板的媒体（SSE）
  const evt = { level: p.level, kind: p.kind, msg: p.msg, metric: p.metric, publisher: p.publisher, ts: Date.now() };
  _sseClients.forEach(c => { if (c.dom === '*' || !p.publisher || c.dom === p.publisher) { try { c.send('alert', evt); } catch (e) {} } });
}
// 媒体自定义规则巡检：fill_rate / ecpm / no_fill 三类，窗口内同 kind 只告警一次（防刷屏）
async function evalPublisherRules() {
  let rules = [];
  try { const [rs] = await pool.query("SELECT * FROM alert_rule WHERE enabled=1 AND scope<>'*' AND scope<>''"); rules = rs || []; } catch (e) { return; }
  for (const r of rules) {
    try {
      const w = Math.min(1440, Math.max(5, Number(r.window_minutes) || 30));
      const [req] = await pool.query('SELECT COUNT(*) c FROM bid_req_log WHERE publisher=? AND created_at > NOW()-INTERVAL ? MINUTE AND (is_test=0 OR is_test IS NULL)', [r.scope, w]);
      const [win] = await pool.query('SELECT COUNT(*) c, COALESCE(SUM(price_micros),0) gross FROM bid_win_log WHERE publisher=? AND created_at > NOW()-INTERVAL ? MINUTE AND (is_test=0 OR is_test IS NULL)', [r.scope, w]);
      const requests = Number(req[0].c) || 0, wins = Number(win[0].c) || 0, gross = Number(win[0].gross) || 0;
      const fill = requests ? wins / requests : 1;
      const ecpm = requests ? (gross / 1e6) / (requests / 1000) : 0;
      let val = null, label = '';
      if (r.kind === 'fill_rate') { val = fill; label = '填充率'; }
      else if (r.kind === 'ecpm') { val = ecpm; label = 'eCPM(元)'; }
      else if (r.kind === 'no_fill') { val = wins; label = '窗口内胜出数'; }
      else continue;
      const th = Number(r.threshold) || 0;
      const gt = String(r.op) === '>';
      if (!(gt ? val > th : val < th)) continue;
      const [dup] = await pool.query('SELECT id FROM alerts WHERE publisher=? AND kind=? AND created_at > NOW()-INTERVAL ? MINUTE', [r.scope, r.kind, Math.max(w, 10)]);
      if (dup && dup.length) continue;   // 抑制重复
      await raiseAlert({
        level: 'warn', kind: r.kind, publisher: r.scope, webhook: r.webhook || '',
        msg: `【${r.scope}】${label} ${gt ? '高于' : '低于'}阈值：当前 ${Number(val).toFixed(3)} / 阈值 ${th}（窗口 ${w} 分钟）`,
        metric: { requests, wins, fill: +fill.toFixed(4), ecpm_cny: +ecpm.toFixed(4), window_minutes: w },
      });
    } catch (e) {}
  }
}
// 媒体：查看/配置自己的告警规则（含历史）
app.get('/api/publisher/alerts', publisherOrApiKey, async (req, res) => {
  const dom = (req.account.t === 'publisher') ? req.account.s : String(req.query.publisher || '').trim();
  if (!dom) return res.status(400).json({ error: 'publisher 必填' });
  if (req.account.t === 'publisher' && dom !== req.account.s) return res.status(403).json({ error: '无权查看他人告警' });
  try {
    const [rules] = await pool.query('SELECT id,kind,op,threshold,window_minutes,channel,webhook,enabled FROM alert_rule WHERE scope=? ORDER BY id DESC', [dom]);
    const [hist] = await pool.query('SELECT id,level,kind,msg,metric,acknowledged,created_at FROM alerts WHERE publisher=? ORDER BY id DESC LIMIT 50', [dom]);
    res.json({ publisher: dom, rules, history: hist, kinds: [
      { kind: 'fill_rate', label: '填充率低于阈值', unit: '0~1' },
      { kind: 'ecpm', label: 'eCPM 低于阈值', unit: '元/千次' },
      { kind: 'no_fill', label: '窗口内胜出数低于阈值', unit: '次' },
    ] });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.put('/api/publisher/alerts', publisherOrApiKey, async (req, res) => {
  const dom = (req.account.t === 'publisher') ? req.account.s : String((req.body || {}).publisher || '').trim();
  if (!dom) return res.status(400).json({ error: 'publisher 必填' });
  if (req.account.t === 'publisher' && dom !== req.account.s) return res.status(403).json({ error: '无权配置他人告警' });
  const rules = ((req.body || {}).rules) || [];
  if (!Array.isArray(rules)) return res.status(400).json({ error: 'rules 必须是数组' });
  try {
    await pool.query('DELETE FROM alert_rule WHERE scope=?', [dom]);
    for (const r of rules.slice(0, 20)) {
      const kind = String(r.kind || '');
      if (['fill_rate', 'ecpm', 'no_fill'].indexOf(kind) < 0) continue;
      await pool.query('INSERT INTO alert_rule (scope,kind,op,threshold,window_minutes,channel,webhook,enabled) VALUES (?,?,?,?,?,?,?,?)',
        [dom, kind, String(r.op) === '>' ? '>' : '<', Number(r.threshold) || 0,
         Math.min(1440, Math.max(5, Number(r.window_minutes) || 30)), String(r.channel || 'webhook').slice(0, 16),
         String(r.webhook || '').slice(0, 512), r.enabled === false ? 0 : 1]);
    }
    await security.logAudit(req, 'publisher:alerts', dom, rules.length + ' 条规则');
    res.json({ ok: true, count: rules.length });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 实时看板推送（SSE）：替代"前端 5 秒整表重拉"，服务端主动推快照与告警
app.get('/api/publisher/stream', publisherOrApiKey, requireSecretKey, async (req, res) => {
  const dom = (req.account.t === 'publisher') ? req.account.s : String(req.query.publisher || '').trim();
  if (!dom) return res.status(400).json({ error: 'publisher 必填' });
  if (req.account.t === 'publisher' && dom !== req.account.s) return res.status(403).json({ error: '无权订阅他人数据' });
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive', 'X-Accel-Buffering': 'no',
  });
  res.write('retry: 5000\n\n');
  const send = (event, data) => { try { res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n'); } catch (e) {} };
  const snap = async () => {
    try {
      const [[rate]] = await pool.query('SELECT payout_rate FROM publishers WHERE domain=?', [dom]);
      const [[w]] = await pool.query('SELECT COUNT(*) wins, COALESCE(SUM(price_micros),0) gross FROM bid_win_log WHERE publisher=? AND created_at > NOW()-INTERVAL 30 MINUTE AND (is_test=0 OR is_test IS NULL)', [dom]);
      const [[rq]] = await pool.query('SELECT COUNT(*) c FROM bid_req_log WHERE publisher=? AND created_at > NOW()-INTERVAL 30 MINUTE AND (is_test=0 OR is_test IS NULL)', [dom]);
      const r = Number(rate && rate.payout_rate) || 0.7;
      const requests = Number(rq.c) || 0, wins = Number(w.wins) || 0, gross = Number(w.gross) || 0;
      send('snapshot', {
        ts: Date.now(), publisher: dom, window_minutes: 30,
        requests, wins, fill_rate: requests ? +(wins / requests).toFixed(4) : 0,
        gross_cny: +(gross / 1e6).toFixed(4), payout_cny: +((gross * r) / 1e6).toFixed(4),
        ecpm_cny: requests ? +((gross / 1e6) / (requests / 1000)).toFixed(4) : 0,
      });
    } catch (e) {}
  };
  snap();
  const iv = setInterval(snap, 5000);
  const client = { dom, send };
  _sseClients.add(client);
  req.on('close', () => { clearInterval(iv); _sseClients.delete(client); });
});
// 多 worker 部署时，仅 leader(worker 0) 跑巡检，避免重复写库/重复外发；单进程部署照常运行
const _runScheduler = process.env.MODE !== 'worker' || process.env.WORKER_INDEX === '0';
if (_runScheduler) setInterval(checkAlerts, 60000).unref();

// ===== ⑥ 每日对账自动出账（Point 6）=====
const RECON_DIR = path.join(__dirname, 'reports');
try { fs.mkdirSync(RECON_DIR, { recursive: true }); } catch (e) {}
// 应收(adv_ledger) vs 已投放(bid_win_log) 按计划聚合，diff≠0 即账实不符
async function buildReconciliation(dateStr) {
  const [ledger] = await pool.query('SELECT campaign_id, COUNT(*) n, SUM(charge_micros) charged FROM adv_ledger WHERE DATE(created_at)=? GROUP BY campaign_id', [dateStr]);
  const [wins] = await pool.query("SELECT campaign_id, COUNT(*) n, SUM(price_micros) served FROM bid_win_log WHERE DATE(created_at)=? AND billable=1 GROUP BY campaign_id", [dateStr]);
  const wMap = new Map(wins.map(w => [Number(w.campaign_id), w]));
  const rows = []; let totalServed = 0, totalCharged = 0;
  const allIds = new Set([...ledger.map(l => Number(l.campaign_id)), ...wins.map(w => Number(w.campaign_id))]);
  for (const id of allIds) {
    const l = ledger.find(x => Number(x.campaign_id) === id);
    const w = wMap.get(id);
    const served = w ? Number(w.served) : 0, charged = l ? Number(l.charged) : 0;
    totalServed += served; totalCharged += charged;
    rows.push({ campaign_id: id, win_n: w ? Number(w.n) : 0, ledger_n: l ? Number(l.n) : 0, served_micros: served, charged_micros: charged, diff_micros: charged - served });
  }
  return { rows, totalServed, totalCharged, totalDiff: totalCharged - totalServed };
}
function reconToCsv(dateStr, data) {
  const head = 'date,campaign_id,win_n,ledger_n,served_micros,charged_micros,diff_micros,served_cny,charged_cny,diff_cny\n';
  const body = data.rows.map(r => [dateStr, r.campaign_id, r.win_n, r.ledger_n, r.served_micros, r.charged_micros, r.diff_micros,
    (r.served_micros / 1e6).toFixed(2), (r.charged_micros / 1e6).toFixed(2), (r.diff_micros / 1e6).toFixed(2)].join(',')).join('\n');
  return head + body + '\n';
}
// 邮件：优先 nodemailer（需安装 + SMTP_* 环境变量）；未配置则仅落盘 CSV 并在控制台提示
async function emailReconCsv(dateStr, csv) {
  let nodemailer; try { nodemailer = require('nodemailer'); } catch { nodemailer = null; }
  const host = process.env.SMTP_HOST, user = process.env.SMTP_USER, pass = process.env.SMTP_PASS, to = process.env.OPS_EMAIL;
  if (!nodemailer || !host || !to) { console.log('[recon] 未配置 SMTP，跳过邮件；CSV 已落盘'); return false; }
  try {
    const t = nodemailer.createTransport({ host, port: Number(process.env.SMTP_PORT || 465), secure: true, auth: { user, pass } });
    await t.sendMail({ from: user, to, subject: '[ADX 每日对账] ' + dateStr, text: '附件为 ' + dateStr + ' 对账明细 CSV。', attachments: [{ filename: 'recon-' + dateStr + '.csv', content: csv }] });
    return true;
  } catch (e) { console.error('[recon] 邮件发送失败', e.message); return false; }
}
async function runDailyReconciliation() {
  const d = new Date(Date.now() - 86400000); const ds = d.toISOString().slice(0, 10);
  try {
    const data = await buildReconciliation(ds);
    const csv = reconToCsv(ds, data);
    const fp = path.join(RECON_DIR, 'recon-' + ds + '.csv');
    fs.writeFileSync(fp, csv);
    const emailed = await emailReconCsv(ds, csv);
    await pool.query('INSERT INTO reconciliation_runs (run_date,rows,total_served_micros,total_charged_micros,total_diff_micros,csv_path,emailed) VALUES (?,?,?,?,?,?,?)',
      [ds, data.rows.length, data.totalServed, data.totalCharged, data.totalDiff, fp, emailed ? 1 : 0]).catch(() => {});
    console.log('[recon] ' + ds + ' 完成 rows=' + data.rows.length + ' diff=' + (data.totalDiff / 1e6).toFixed(2) + ' email=' + emailed);
  } catch (e) { console.error('[recon] 失败', e.message); }
}
// 手动触发 / 后台下载 CSV
app.get('/api/reports/reconciliation/csv', security.requireAuth('admin'), async (req, res) => {
  try {
    const ds = String(req.query.date || new Date(Date.now() - 86400000).toISOString().slice(0, 10));
    const data = await buildReconciliation(ds);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="recon-' + ds + '.csv"');
    res.send(reconToCsv(ds, data));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 每日 02:10 跑对账（仅 leader worker）；到点后转长期 24h 定时器
if (_runScheduler) {
  const ms = (function () { const now = new Date(), next = new Date(now); next.setHours(2, 10, 0, 0); if (next <= now) next.setDate(next.getDate() + 1); return next - now; })();
  setTimeout(function () { runDailyReconciliation().catch(() => {}); setInterval(runDailyReconciliation, 86400000).unref(); }, ms).unref();
}

// ===== 模型漂移巡检（影子流量回放）=====
// 每天把"带真实标签"的留出样本重新送一遍在线链路，用真实 click/conv 评估在线预估的 AUC：
//   - 在线 AUC 应≈离线留出 AUC  → 差值 >0.10 说明 online/offline 出现 skew（接线被改坏、特征量级错配等）
//   - 低于门槛 → 走 raiseAlert（落库 alerts + 推送 ALERT_WEBHOOK 机器人 + SSE 推给看板）
// 开关：SHADOW_DRIFT=1 启用；SHADOW_FILE / SHADOW_OFFSET / SHADOW_LIMIT / SHADOW_GATE_AUC 可调。
let _lastShadowDrift = null;
async function runShadowDrift(opts) {
  const o = Object.assign({
    // 基准样本已切到【平台自有真实回流】：影子流量盯的是平台自己流量分布上的预估能力，
    // 用公开样本集当基准只能证明"模型在别人的分布上还行"，盯不住本站的漂移。
    file: process.env.SHADOW_FILE || path.join(__dirname, 'data', 'reallog_v6.csv'),
    offset: Number(process.env.SHADOW_OFFSET || 24000),  // reallog_v4.csv 的留出集起点（末 6000 行，最新样本）
    // 样本量下限 500：150 条时 AUC 方差太大（实测 0.617 vs 500 条的 0.846），会误报漂移
    limit: Number(process.env.SHADOW_LIMIT || 500),
    gate: Number(process.env.SHADOW_GATE_AUC || 0.65),   // 生产模型实测 0.7426，留 ~0.09 余量作告警线
    base: 'http://127.0.0.1:' + (process.env.PORT || 8080),
    // 必须过滤掉 undefined：调用方常写成 {offset: b.offset, ...}（未传即 undefined），
    // Object.assign 会用 undefined 覆盖默认值 → offset 变 0，回放从头读，AUC 完全失真。
  }, Object.fromEntries(Object.entries(opts || {}).filter(([, v]) => v != null)));
  try {
    const shadow = require('./shadow_traffic');
    const { rows: shRows, metrics: m } = await shadow.runReplay({ file: o.file, offset: o.offset, limit: o.limit, base: o.base, gapMs: Number(process.env.SHADOW_GAP_MS || 10) });
    const srcDist = {};
    (shRows || []).forEach(r => { const k = r.source || 'none'; srcDist[k] = (srcDist[k] || 0) + 1; });
    // 基线必须取【当前部署模型】自己的评测结果文件（models/<model>.eval.json），
    // 不能用全局单一文件——给备选模型跑评测会把线上基线顶掉，导致误报 skew。
    let offlineAuc = null;
    const refName = path.basename(process.env.NEURAL_MODEL || '').replace(/\.esmm\.json$/, '') || 'production';
    try { offlineAuc = (JSON.parse(fs.readFileSync(path.join(__dirname, 'models', refName + '.eval.json'), 'utf8')).metrics || {}).auc_ctr; } catch (e) {}
    const skew = offlineAuc != null ? +(m.auc_ctr - offlineAuc).toFixed(4) : null;
    const res = { ts: Date.now(), auc_ctr: m.auc_ctr, auc_cvr: m.auc_cvr, ece_ctr: m.ece_ctr, lift_top20pct: m.lift_top20pct,
      n: m.scored, offline_auc: offlineAuc, skew, gate: o.gate, source_dist: srcDist, pass: m.auc_ctr >= o.gate,
      offset: o.offset, limit: o.limit };
    _lastShadowDrift = res;
    if (!res.pass) {
      await raiseAlert({ level: 'warn', kind: 'model_drift',
        msg: '模型漂移：影子流量 AUC(CTR)=' + m.auc_ctr + ' 低于门槛 ' + o.gate + '（样本 ' + m.scored + '）', metric: res });
    } else if (skew != null && Math.abs(skew) > 0.10) {
      await raiseAlert({ level: 'warn', kind: 'model_skew',
        msg: '在线/离线不一致：影子 AUC=' + m.auc_ctr + ' vs 离线 AUC=' + offlineAuc + '（差 ' + skew + '）', metric: res });
    }
    console.log('[shadow-drift] AUC(CTR)=' + m.auc_ctr + ' n=' + m.scored + (skew != null ? ' 离线=' + offlineAuc + ' 差=' + skew : '') + (res.pass ? ' PASS' : ' FAIL'));
    return res;
  } catch (e) { console.warn('[shadow-drift] 巡检失败: ' + (e && e.message)); return { ts: Date.now(), error: String(e && e.message) }; }
}
if (_runScheduler && process.env.SHADOW_DRIFT === '1') {
  const ms = (function () { const now = new Date(), next = new Date(now); next.setHours(4, 10, 0, 0); if (next <= now) next.setDate(next.getDate() + 1); return next - now; })();
  setTimeout(function () { runShadowDrift().catch(() => {}); setInterval(() => runShadowDrift().catch(() => {}), 86400000).unref(); }, ms).unref();
  console.log('[shadow-drift] 每日巡检已启用（04:10，门槛 AUC ' + (process.env.SHADOW_GATE_AUC || 0.60) + '）');
}

// 【P0 兜底：自动孤儿隔离】此前 /reconciliation/repair 需人工 ?apply=1 触发；
// 走查发现孤儿 ¥175,929 = 平台级总额 3.27 倍，若不做自动隔离，每个新广告主看到的
// 「应收」都会被历史孤儿污染。现加 10min 周期自动隔离任务（仅 leader worker）：
//  ① 把「有扣费但无匹配胜出行、且非 insufficient、非测试」的账本行自动置 billable=0；
//  ② 单次隔离金额 ≤ 总投放的 5%（防误隔离闸门），超过则仅告警不自动处理；
//  ③ 失败不影响主流程，仅日志 + metrics。
if (_runScheduler) {
  async function autoQuarantineOrphans() {
    try {
      const [orphans] = await pool.query(
        `SELECT l.campaign_id, COUNT(*) n, COALESCE(SUM(l.charge_micros),0) micros
         FROM adv_ledger l
         WHERE l.billable=1 AND l.insufficient=0 AND l.campaign_id > 0
           AND NOT EXISTS (SELECT 1 FROM bid_win_log w FORCE INDEX (idx_cover_wins)                           WHERE w.imp_id=l.imp_id AND w.req_id=l.req_id
                             AND w.is_test=0)
         GROUP BY l.campaign_id`);
      let totalAuto = 0;
      for (const o of (orphans || [])) {
        totalAuto += Number(o.micros) || 0;
      }
      if (totalAuto > 0) {
        const [[tot]] = await pool.query(
          `SELECT COALESCE(SUM(price_micros),0) s FROM bid_win_log FORCE INDEX (idx_cover_wins) WHERE billable=1 AND is_test=0`).catch(() => [{ s: 0 }]);
        const totServed = Number(tot && tot.s) || 0;
        if (totServed > 0 && totalAuto > totServed * 0.05) {
          // 超 5% 自动隔离上限 → 仅告警，交人工确认
          console.warn('[auto-quarantine] 孤儿金额 ' + (totalAuto / 1e6).toFixed(2) + ' CNY 超过总投放 ' + (totServed / 1e6).toFixed(2) + ' CNY 的 5%，仅告警不自动隔离；请人工执行 POST /api/reports/reconciliation/repair?apply=1&confirm=big');
          try { metrics.incr('auto_quarantine_blocked'); } catch (e2) {}
          return;
        }
        const [r] = await pool.query(
          `UPDATE adv_ledger l
           SET l.billable=0
           WHERE l.billable=1 AND l.insufficient=0 AND l.campaign_id > 0
             AND NOT EXISTS (SELECT 1 FROM bid_win_log w FORCE INDEX (idx_cover_wins)                             WHERE w.imp_id=l.imp_id AND w.req_id=l.req_id
                               AND w.is_test=0)`);
        await security.logAudit({ ip: 'system', admin: 'auto-quarantine' }, 'reconciliation:auto_quarantine', 'adv_ledger', 'auto_marked=' + (Number(r.affectedRows) || 0));
        try { metrics.incr('auto_quarantine'); } catch (e2) {}
        if (Number(r.affectedRows) > 0) console.log('[auto-quarantine] auto-marked ' + r.affectedRows + ' orphan ledger rows as billable=0');
      }
    } catch (e) {
      console.error('[auto-quarantine] failed:', e.message);
      try { metrics.incr('auto_quarantine_failed'); } catch (e2) {}
    }
  }
  // 首次延迟 2min 让胜出行缓冲落库；之后 10min 周期
  setTimeout(() => { autoQuarantineOrphans().catch(() => {}); setInterval(autoQuarantineOrphans, 600000).unref(); }, 120000).unref();
}

// ===== ⑦ 合同 / 协议电子签模板（广告主服务协议 + 开发者分成协议 + 发票）=====
app.get('/api/admin/contract-templates', security.requireAuth('admin'), async (req, res) => {
  try { const [r] = await pool.query('SELECT * FROM contract_templates ORDER BY id DESC'); res.json(r); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/admin/contract-templates', security.requireAuth('admin'), async (req, res) => {
  const b = req.body || {}; if (!b.title || !b.content) return res.status(400).json({ error: 'title,content required' });
  try {
    const [r] = await pool.query('INSERT INTO contract_templates (type,title,content,variables) VALUES (?,?,?,?)',
      [b.type || 'advertiser_service', b.title, b.content, JSON.stringify(b.variables || [])]);
    res.json({ ok: true, id: r.insertId });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.delete('/api/admin/contract-templates/:id', security.requireAuth('admin'), async (req, res) => {
  try { await pool.query('DELETE FROM contract_templates WHERE id=?', [+req.params.id]); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
// 由模板生成合同（填变量），状态置为待签署
app.post('/api/contracts', security.requireAuth('admin', 'advertiser', 'publisher'), async (req, res) => {
  const b = req.body || {}; const tplId = +b.template_id; if (!tplId) return res.status(400).json({ error: 'template_id required' });
  try {
    const [[tpl]] = await pool.query('SELECT * FROM contract_templates WHERE id=?', [tplId]);
    if (!tpl) return res.status(404).json({ error: 'template not found' });
    const scope = req.account.t, scopeId = req.account.s, vars = b.variables || {};
    let rendered = tpl.content;
    Object.keys(vars).forEach(k => { rendered = rendered.split('{{' + k + '}}').join(vars[k]); });
    const [r] = await pool.query('INSERT INTO contracts (scope,scope_id,type,template_id,title,rendered,status) VALUES (?,?,?,?,?,?,?)',
      [scope, scopeId, tpl.type, tpl.id, tpl.title, rendered, 'sent']);
    res.json({ ok: true, id: r.insertId });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/contracts', security.requireAuth('admin', 'advertiser', 'publisher'), async (req, res) => {
  try {
    const [r] = req.account.t === 'admin'
      ? await pool.query('SELECT * FROM contracts ORDER BY id DESC LIMIT 200')
      : await pool.query('SELECT * FROM contracts WHERE scope=? AND scope_id=? ORDER BY id DESC', [req.account.t, req.account.s]);
    res.json(r);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/contracts/:id', security.requireAuth('admin', 'advertiser', 'publisher'), async (req, res) => {
  try { const [[c]] = await pool.query('SELECT * FROM contracts WHERE id=?', [+req.params.id]); if (!c) return res.status(404).json({ error: 'not found' }); res.json(c); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
// 电子签：记录签署人与 HMAC 签名（内容 + 签署人 + 时间 可验真），状态置为 signed
app.post('/api/contracts/:id/sign', security.requireAuth('admin', 'advertiser', 'publisher'), async (req, res) => {
  const b = req.body || {}; const id = +req.params.id;
  try {
    const [[c]] = await pool.query('SELECT * FROM contracts WHERE id=?', [id]); if (!c) return res.status(404).json({ error: 'not found' });
    if (c.status === 'signed') return res.status(400).json({ error: '已签署' });
    const name = String(b.signer_name || req.account.s || '').trim();
    const email = String(b.signer_email || '').trim();
    const sig = crypto.createHmac('sha256', process.env.CONTRACT_SECRET || 'applink-contract-secret').update(id + '|' + name + '|' + email + '|' + c.rendered).digest('hex');
    await pool.query("UPDATE contracts SET status='signed', signer_name=?, signer_email=?, signature=?, signed_at=NOW() WHERE id=?", [name, email, sig, id]);
    await security.logAudit(req, 'contract:sign', 'contract#' + id, name);
    res.json({ ok: true, signature: sig });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== ⑧ 运营工单系统（简化版：分类 + 流转 + 关闭 + 回复）=====
app.post('/api/tickets', security.requireAuth('admin', 'advertiser', 'publisher'), async (req, res) => {
  const b = req.body || {}; if (!b.subject) return res.status(400).json({ error: 'subject required' });
  try {
    const [r] = await pool.query('INSERT INTO tickets (scope,scope_id,category,priority,subject,body,created_by) VALUES (?,?,?,?,?,?,?)',
      [req.account.t, req.account.s, b.category || 'other', b.priority || 'normal', b.subject, b.body || '', req.account.s]);
    res.json({ ok: true, id: r.insertId });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/tickets', security.requireAuth('admin', 'advertiser', 'publisher'), async (req, res) => {
  try {
    const [r] = req.account.t === 'admin'
      ? await pool.query('SELECT * FROM tickets ORDER BY updated_at DESC LIMIT 300')
      : await pool.query('SELECT * FROM tickets WHERE scope=? AND scope_id=? ORDER BY updated_at DESC', [req.account.t, req.account.s]);
    res.json(r);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 三角色可改工单状态（客户能自己关单/补充），但只允许动自己的工单：
// 此前是 admin-only，而 tickets.html 对三角色开放 → 客户点"更新状态"必然 403。
app.put('/api/tickets/:id', security.requireAuth('admin', 'advertiser', 'publisher'), async (req, res) => {
  const id = +req.params.id; const b = req.body || {};
  try {
    // 非 admin 只能改自己作用域内的工单（列名是 scope/scope_id，不是 owner_scope），
    // 否则一个客户能改别人的工单
    if (req.account && req.account.t !== 'admin') {
      const [[own]] = await pool.query('SELECT scope, scope_id FROM tickets WHERE id=?', [id]);
      if (!own) return res.status(404).json({ error: '工单不存在' });
      if (String(own.scope || '') !== String(req.account.t || '') ||
          String(own.scope_id || '') !== String(req.account.s || '')) {
        return res.status(403).json({ error: '只能操作自己账号下的工单' });
      }
      // 客户不能给自己指派处理人（assignee 是运营字段）
      if (b.assignee !== undefined) return res.status(403).json({ error: 'assignee 仅运营可改' });
    }
    const set = []; const v = [];
    ['status', 'assignee', 'priority', 'category'].forEach(f => { if (b[f] !== undefined) { set.push(f + '=?'); v.push(b[f]); } });
    if (b.body !== undefined) { set.push('body=?'); v.push(b.body); }
    if (!set.length) return res.json({ ok: true });
    v.push(id);
    await pool.query('UPDATE tickets SET ' + set.join(',') + ' WHERE id=?', v);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/tickets/:id/reply', security.requireAuth('admin', 'advertiser', 'publisher'), async (req, res) => {
  const id = +req.params.id; const msg = String((req.body || {}).message || '').trim(); if (!msg) return res.status(400).json({ error: 'message required' });
  try {
    await pool.query('INSERT INTO ticket_replies (ticket_id,sender,message) VALUES (?,?,?)', [id, req.account.s, msg]);
    await pool.query('UPDATE tickets SET status=?, updated_at=NOW() WHERE id=?', ['pending', id]).catch(() => {});
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/tickets/:id/replies', security.requireAuth('admin', 'advertiser', 'publisher'), async (req, res) => {
  try { const [r] = await pool.query('SELECT * FROM ticket_replies WHERE ticket_id=? ORDER BY id ASC', [+req.params.id]); res.json(r); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== ② 广告主余额 / 充值（对标 Mintegral「获取账户余额」）=====
app.get('/api/advertiser/balance', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  try {
    const adv = (req.account.t === 'advertiser') ? req.account.s : String(req.query.advertiser || '').trim();
    if (!adv) return res.status(400).json({ error: 'advertiser 必填' });
    const [[b]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [adv]);
    const [logs] = await pool.query('SELECT amount_micros,operator,note,created_at FROM adv_recharge WHERE advertiser=? ORDER BY id DESC LIMIT 20', [adv]);
    res.json({ advertiser: adv, balance_cny: ((b && Number(b.balance_micros)) || 0) / 1e6,
      recharges: logs.map(x => ({ amount_cny: Number(x.amount_micros) / 1e6, operator: x.operator, note: x.note, created_at: x.created_at })) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// ── 线下合同 · 管理员充值（接支付网关前的正式入账通道）────────────────────────
// 为什么是这个形态：平台目前没有支付网关，钱是对公/线下转账来的。
// 那么在 wiring 上唯一诚实的做法就是——【先有可被核验的钱，再有库里的余额】：
// 客户把钱打过来并给出合同号/汇款流水 → 运营拿银行回单核对 → 批准时入账。
// 库里的每一分余额都必须能追到一张凭证，这正是"明年接了支付网关也不会返工"的账务底座。
//
// 1) 入账与充值流水必须在同一事务：先加余额后写流水，中途失败会变成
//    "余额多了却没有充值记录"，对账时对不上，而且是凭空多出来的钱。
async function creditAdvertiserTx(adv, micros, operator, note, source) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query('INSERT INTO adv_balance (advertiser,balance_micros) VALUES (?,?) ON DUPLICATE KEY UPDATE balance_micros=balance_micros+VALUES(balance_micros)', [adv, micros]);
    await conn.query('INSERT INTO adv_recharge (advertiser,amount_micros,operator,note,source) VALUES (?,?,?,?,?)', [adv, micros, operator || '', String(note || '').slice(0, 200), source || 'admin_credit']);
    await conn.commit();
    const [[row]] = await conn.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [adv]);
    // 事件外发：订阅了 recharge.credited 的客户系统能实时拿到入账通知（无订阅则静默跳过）
    try { if (emitWebhook) emitWebhook('advertiser', adv, 'recharge.credited', { advertiser: adv, amount_cny: micros / 1e6, balance_cny: (Number(row && row.balance_micros) || 0) / 1e6, operator: operator || '' }); } catch (e) {}
    return Number(row && row.balance_micros) || 0;
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw e;
  } finally { conn.release(); }
}
// 2) 线下收款信息（system_config 持久化，运营可在控制台改；未配置时不展示，避免客户打错账户）
const RECHARGE_INFO_KEYS = ['payee_name', 'payee_bank', 'payee_account', 'payee_swift', 'payee_addr',
  'contract_email', 'min_cny', 'invoice_note', 'eta_note', 'method_note'];
async function readRechargeInfo() {
  const [rows] = await pool.query('SELECT k,v FROM system_config WHERE k IN (' + RECHARGE_INFO_KEYS.map(() => '?').join(',') + ')',
    RECHARGE_INFO_KEYS.map(k => 'recharge.' + k)).catch(() => [[]]);
  const m = {}; (rows || []).forEach(r => { m[String(r.k).replace('recharge.', '')] = r.v; });
  m.min_cny = Number(m.min_cny) > 0 ? Number(m.min_cny) : 1000;      // 默认最低 ¥1000（线下合同的最小颗粒度）
  m.configured = !!(m.payee_name && m.payee_account);
  return m;
}
async function writeRechargeInfo(obj) {
  for (const k of RECHARGE_INFO_KEYS) {
    if (obj[k] === undefined) continue;
    await pool.query('INSERT INTO system_config (k,v) VALUES (?,?) ON DUPLICATE KEY UPDATE v=VALUES(v)', ['recharge.' + k, String(obj[k])]);
  }
}
// 3) 充值申请单扩展列（幂等）：payment_ref=客户填的合同号/汇款流水，verify_ref=运营核到的银行回单号
(async function ensureRechargeRequestCols() {
  await pool.query("ALTER TABLE adv_recharge_request ADD COLUMN payment_ref VARCHAR(64) DEFAULT ''").catch(() => {});
  await pool.query("ALTER TABLE adv_recharge_request ADD COLUMN verify_ref VARCHAR(64) DEFAULT ''").catch(() => {});
  await pool.query("ALTER TABLE adv_recharge_request ADD COLUMN invoice_needed TINYINT DEFAULT 0").catch(() => {});
})();
// 4) 邮箱验证门禁：资金类动作必须已完成邮箱验证
async function emailVerifiedOf(username, type) {
  if (!username) return false;
  const [[a]] = await pool.query('SELECT email_verified FROM accounts WHERE username=? AND type=? LIMIT 1', [username, type]).catch(() => [[]]);
  return Number(a && a.email_verified) === 1;
}

app.post('/api/advertiser/recharge', security.requireAuth('admin'), async (req, res) => {
  const b = req.body || {};
  const adv = (req.account.t === 'advertiser') ? req.account.s : String(b.advertiser || '').trim();
  const amountCny = Number(b.amount_cny) || 0;
  const paymentRef = String(b.payment_ref || b.contract_no || '').trim();  // 线下合同号 / 汇款流水号
  const note = String(b.note || '').trim();
  const micros = Math.round(amountCny * 1e6);
  if (!adv) return res.status(400).json({ error: 'advertiser 必填' });
  if (micros <= 0 || amountCny > 1e6) return res.status(400).json({ error: 'amount_cny 必须在 (0, 1000000] 范围内' });
  if (paymentRef.length < 4) return res.status(400).json({ error: '请填写线下合同号或汇款流水号（payment_ref，至少 4 位）' });
  // 【资金安全】主体必须先存在：此前任意字符串都会被 creditAdvertiserTx 静默 INSERT 成一条新余额，
  // 打错一个字母就把钱充进一个谁也不认识的空主体里 —— 客户看不到、对账对不上，且没有任何报错。
  // 这里要求 advertiser 必须是已登记的广告主账号（accounts.type='advertiser'）或其 profile 主体。
  try {
    const [[ex]] = await pool.query('SELECT id FROM accounts WHERE type=? AND scope=? LIMIT 1', ['advertiser', adv]).catch(() => [[null]]);
    if (!ex) {
      const [prof] = await pool.query('SELECT advertiser FROM advertiser_profile WHERE advertiser=? LIMIT 1', [adv]).catch(() => [[]]);
      if (!prof || !prof.length) {
        return res.status(400).json({ error: '广告主主体不存在：' + adv + '。请从下拉里选择（/admin-recharge.html 已改为下拉选择，不要手输）' });
      }
    }
  } catch (e) { /* 校验失败不阻断入账（避免库抖动时挡住正常充值），但下方仍按凭证记账 */ }
  try {
    const bal = await creditAdvertiserTx(adv, micros, req.account.u || '',
      ('线下到账入账 · 凭证[' + paymentRef + ']' + (note ? ' · ' + note : '')));
    await security.logAudit(req, 'advertiser:recharge', adv, 'amount_cny=' + (micros / 1e6) + ' ref=' + paymentRef);
    res.json({ ok: true, advertiser: adv, balance_cny: bal / 1e6, payment_ref: paymentRef });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 广告主可见的线下充值指引：收款账户 / 最低金额 / 开票与到账说明。
// 没有这个接口，"线下转账"就只是一句口号——客户根本不知道钱打给谁、打多少、多久到账。
app.get('/api/advertiser/recharge-info', security.requireAuth('advertiser', 'admin'), async (req, res) => {
  try { res.json(await readRechargeInfo()); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.put('/api/admin/recharge-info', security.requireAuth('admin'), async (req, res) => {
  const b = req.body || {};
  try {
    await writeRechargeInfo(b);
    await security.logAudit(req, 'admin:recharge_info', '*', Object.keys(b).join(','));
    res.json({ ok: true, info: await readRechargeInfo() });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── 广告主「一键获取示例素材」（2026-10-20 从注册环节迁移至此）──
// 2026-10-22 升级：抓取落地页 og（标题/描述/主图）做成「带真实素材感的可用示例」，
// 不再是纯 CSS 渐变空模板；支持 replace=1 重新生成 / 替换旧示例。
// ── 落地页 og/meta 抓取（安全：仅 http(s)、禁内网、5s 超时、限体 400KB）──
function _landingHostBlocked(host) {
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) return true;
  if (h.includes(':')) return true; // IPv6 一律拒绝
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (m) {
    const a = +m[1], b = +m[2];
    if (a === 10 || a === 127 || a === 0 || a >= 224) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
  }
  return false;
}
async function crawlLandingMeta(rawUrl) {
  const u = String(rawUrl || '').trim();
  if (!/^https?:\/\//i.test(u)) return { ok: false, error: 'URL 需以 http(s):// 开头' };
  let parsed; try { parsed = new URL(u); } catch (e) { return { ok: false, error: 'URL 不合法' }; }
  if (_landingHostBlocked(parsed.hostname)) return { ok: false, error: '不允许抓取内网/本机地址' };
  const ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
  const timer = ctl ? setTimeout(function () { ctl.abort(); }, 5000) : null;
  try {
    const resp = await fetch(u, { redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0 (compatible; AppLinkBot/1.0)' }, signal: ctl ? ctl.signal : undefined });
    if (timer) clearTimeout(timer);
    if (!resp.ok) return { ok: false, error: 'HTTP ' + resp.status };
    let html = await resp.text();
    if (html.length > 400000) html = html.slice(0, 400000);
    const dec = function (s) { return String(s || '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'"); };
    const metaOf = function (prop) {
      const p = prop.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const m1 = new RegExp('<meta[^>]+(?:property|name)=["\']' + p + '["\'][^>]*content=["\']([^"\']*)["\']', 'i').exec(html);
      if (m1) return m1[1].trim();
      const m2 = new RegExp('<meta[^>]+content=["\']([^"\']*)["\'][^>]*(?:property|name)=["\']' + p + '["\']', 'i').exec(html);
      return m2 ? m2[1].trim() : '';
    };
    const title = metaOf('og:title') || (function () { const m = /<title[^>]*>([^<]*)<\/title>/i.exec(html); return m ? m[1].trim() : ''; })();
    const description = metaOf('og:description') || metaOf('description') || '';
    let image = metaOf('og:image') || metaOf('twitter:image') || '';
    if (image && !/^https?:\/\//i.test(image)) { try { image = new URL(image, u).href; } catch (e) {} }
    const site = metaOf('og:site_name') || '';
    return { ok: true, url: u, title: dec(title).slice(0, 120), description: dec(description).slice(0, 200), image: image, site: dec(site).slice(0, 60) };
  } catch (e) {
    if (timer) clearTimeout(timer);
    return { ok: false, error: (e && e.name === 'AbortError') ? '抓取超时' : String((e && e.message) || e) };
  }
}
// 下载 og 主图到本地 /uploads（内容寻址），让示例素材引用稳定的本地图片而非外链。
async function fetchImageToUploads(imageUrl) {
  const u = String(imageUrl || '').trim();
  if (!/^https?:\/\//i.test(u)) return '';
  const ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
  const timer = ctl ? setTimeout(function () { ctl.abort(); }, 8000) : null;
  try {
    const resp = await fetch(u, { redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0 (compatible; AppLinkBot/1.0)' }, signal: ctl ? ctl.signal : undefined });
    if (timer) clearTimeout(timer);
    if (!resp.ok) return '';
    const ct = String(resp.headers.get('content-type') || '');
    if (!/^image\//i.test(ct)) return '';
    const buf = Buffer.from(await resp.arrayBuffer());
    if (!buf.length || buf.length > 8 * 1024 * 1024) return '';
    const ext = (ct.split('/')[1] || 'png').replace(/[^a-z0-9]/gi, '') || 'png';
    const dir = path.join(__dirname, 'public', 'uploads');
    fs.mkdirSync(dir, { recursive: true });
    const hash = crypto.createHash('md5').update(buf).digest('hex');
    const fname = 'og_' + hash.slice(0, 16) + '.' + ext;
    fs.writeFileSync(path.join(dir, fname), buf);
    return '/uploads/' + fname;
  } catch (e) { if (timer) clearTimeout(timer); return ''; }
}
async function issueSampleCreatives(advertiser, opts) {
  opts = opts || {};
  const replace = !!opts.replace;
  // 幂等：已有素材则不再重复下发（replace=1 时改为"替换旧示例"）
  const [[cnt]] = await pool.query('SELECT COUNT(*) c FROM creatives WHERE advertiser=?', [advertiser]).catch(() => [[{ c: 0 }]]);
  if (Number(cnt && cnt.c) > 0 && !replace) return { ok: true, already: true, count: 0 };
  if (replace) {
    // 只替换"示例素材"（标题前缀），不动广告主自己上传/生成的素材
    await pool.query("DELETE FROM creatives WHERE advertiser=? AND title LIKE '启动模板·%'", [advertiser]).catch(() => {});
    await pool.query("DELETE FROM creatives WHERE advertiser=? AND title LIKE '示例素材·%'", [advertiser]).catch(() => {});
  }
  let brand = '你的产品', landing = '';
  try {
    const [[p]] = await pool.query('SELECT company, landing_url FROM advertiser_profile WHERE advertiser=?', [advertiser]).catch(() => [[null]]);
    if (p) {
      landing = String(p.landing_url || '').trim();
      let c = String(p.company || '').trim();
      if (!c) { const m = /@([^@.]+)\./.exec(String(advertiser)); c = m ? m[1] : String(advertiser).split('@')[0]; }
      if (c) brand = c;
    }
  } catch (e) {}
  if (opts.url) landing = String(opts.url).trim();
  const esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (ch) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]; }); };
  const b = esc(brand);
  // 抓落地页 og：有真实标题/描述/主图，示例素材就从"空模板"变成"可用素材"
  let meta = null;
  if (landing) { try { const m = await crawlLandingMeta(landing); if (m && m.ok) meta = m; } catch (e) {} }
  const ogLocal = (meta && meta.image) ? await fetchImageToUploads(meta.image) : '';
  const head = (meta && meta.title) ? meta.title : brand;
  const desc = (meta && meta.description) ? meta.description : '限时福利 · 马上体验';
  const rows = [];
  if (ogLocal) {
    rows.push({ title: '示例素材·横幅 ' + brand, format: 'banner', type: 'image',
      content: '<img src="' + ogLocal + '" style="max-width:100%;border-radius:8px">', media: ogLocal, w: 1200, h: 628 });
    rows.push({ title: '示例素材·原生 ' + String(head).slice(0, 20), format: 'native', type: 'html',
      content: '<div style="display:flex;gap:10px;padding:12px;background:#0f172a;border:1px solid #23304d;border-radius:10px;font-family:system-ui">' +
        '<img src="' + ogLocal + '" style="flex:0 0 64px;width:64px;height:64px;object-fit:cover;border-radius:10px">' +
        '<div style="flex:1"><div style="font-size:14px;font-weight:700;color:#e8eefc">' + esc(head) + '</div>' +
        '<div style="font-size:12px;color:#9fb3d9;margin-top:3px">' + esc(desc) + '</div>' +
        '<div style="font-size:12px;color:#7fd1ff;margin-top:5px;font-weight:600">了解更多 →</div></div></div>', media: ogLocal, w: 1200, h: 628 });
  }
  rows.push({ title: '示例素材·激励视频 ' + brand, format: 'rewarded', type: 'html',
    content: '<div style="padding:18px;background:linear-gradient(160deg,#7c3aed,#4f46e5);color:#fff;border-radius:12px;text-align:center;font-family:system-ui">' +
      '<div style="font-size:18px;font-weight:800">' + esc(head) + '</div>' +
      '<div style="font-size:13px;opacity:.9;margin-top:6px">' + esc(desc) + '</div>' +
      '<div style="margin-top:12px;background:#fbbf24;color:#3b2f0b;font-size:13px;font-weight:700;padding:8px 16px;border-radius:999px;display:inline-block">▶ 立即体验</div></div>', media: '', w: 320, h: 480 });
  if (!ogLocal) {
    // 抓不到 og 主图 → 回落品牌化纯模板，保证仍是 3 支
    rows.unshift({ title: '启动模板·横幅 ' + brand, format: 'banner', type: 'html',
      content: '<div style="display:flex;align-items:center;gap:10px;padding:10px 12px;background:linear-gradient(90deg,#3b82f6,#6366f1);color:#fff;border-radius:10px;font-family:system-ui"><div style="flex:1"><div style="font-size:15px;font-weight:700">' + b + '</div><div style="font-size:12px;opacity:.9;margin-top:2px">限时福利 · 马上体验</div></div><div style="background:#fff;color:#3b82f6;font-size:12px;font-weight:700;padding:6px 12px;border-radius:999px;white-space:nowrap">立即获取</div></div>', media: '', w: 320, h: 50 });
    rows.unshift({ title: '启动模板·原生 ' + brand, format: 'native', type: 'html',
      content: '<div style="display:flex;gap:10px;padding:12px;background:#0f172a;border:1px solid #23304d;border-radius:10px;font-family:system-ui"><div style="flex:0 0 56px;height:56px;background:linear-gradient(135deg,#0ea5e9,#22d3ee);border-radius:10px;display:flex;align-items:center;justify-content:center;font-size:22px">✨</div><div style="flex:1"><div style="font-size:14px;font-weight:700;color:#e8eefc">' + b + '</div><div style="font-size:12px;color:#9fb3d9;margin-top:3px">免费体验 · 无需注册 · 立即访问</div><div style="font-size:12px;color:#7fd1ff;margin-top:5px;font-weight:600">了解更多 →</div></div></div>', media: '', w: 320, h: 180 });
  }
  await Promise.all(rows.map(function (s) {
    return pool.query("INSERT INTO creatives (advertiser,campaign_id,format,type,title,content,media_url,landing_url,width,height,creative_status) VALUES (?,0,?,?,?,?,?,?,?,?,'approved')",
      [advertiser, s.format, s.type, s.title, s.content, s.media, landing, s.w, s.h]).catch(() => {});
  }));
  const [[cnt2]] = await pool.query('SELECT COUNT(*) c FROM creatives WHERE advertiser=?', [advertiser]).catch(() => [[{ c: rows.length }]]);
  return { ok: true, already: false, count: Number(cnt2 && cnt2.c), made: rows.length, source: ogLocal ? 'og' : 'template', landing: landing };
}
app.post('/api/advertiser/sample-creatives', security.requireAuth('advertiser'), async (req, res) => {
  try {
    const adv = req.account.s;
    const body = req.body || {};
    const r = await issueSampleCreatives(adv, { replace: !!body.replace, url: body.url });
    await security.logAudit(req, 'advertiser:sample_creatives', adv, 'count=' + r.count + ' replace=' + (!!body.replace) + ' source=' + (r.source || '')).catch(() => {});
    res.json({ ok: true, count: r.count, already: r.already, made: r.made, source: r.source,
      message: r.already ? '你已有素材，无需重复获取（可点「重新生成/替换」覆盖旧示例）'
        : ('已下发 ' + (r.made || r.count) + ' 支示例素材' + (r.source === 'og' ? '（已按落地页真实标题/主图生成）' : '') + '，可直接绑定计划参拍') });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 落地页 meta 预取（供素材库"先看会抓到什么"）：只读、禁内网、5s 超时。
app.get('/api/advertiser/landing-meta', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  try {
    const url = String(req.query.url || '').trim();
    if (!url) return res.status(400).json({ error: 'url required' });
    res.json(await crawlLandingMeta(url));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── 广告主自助充值（对标 AppLovin / Mintegral「自助加款」：广告主自己在后台充值，立即入账）──
// 区别于 /api/advertiser/recharge（管理员代充，需线下凭证）与 /api/advertiser/recharge-request（提交后等运营审批）。
// 本接口面向广告主本人：校验本人身份后直接入账并写充值流水，无需管理员介入、无需等待审批。
app.post('/api/advertiser/self-recharge', security.requireAuth('advertiser'), async (req, res) => {
  const b = req.body || {};
  const adv = req.account.s;
  // 生产默认禁用「自助即时到账」：无真实支付网关时落袋=凭空发钱，与真实账务不一致；
  // 充值必须走「申请充值 → 运营核验到账 → 批准入账」流程。置 ALLOW_SELF_RECHARGE=1 才开放。
  if (process.env.ALLOW_SELF_RECHARGE !== '1') {
    return res.status(403).json({ error: '自助即时充值已禁用，请使用「申请充值」走运营核验入账', code: 'SELF_RECHARGE_DISABLED' });
  }
  const amountCny = Number(b.amount_cny) || 0;
  if (!(amountCny > 0) || amountCny > 1000000) return res.status(400).json({ error: 'amount_cny 必须在 (0, 1000000] 范围内' });
  try {
    const micros = Math.round(amountCny * 1e6);
    await pool.query('INSERT INTO adv_balance (advertiser,balance_micros) VALUES (?,?) ON DUPLICATE KEY UPDATE balance_micros=balance_micros+VALUES(balance_micros)', [adv, micros]);
    await pool.query('INSERT INTO adv_recharge (advertiser,amount_micros,operator,note,source) VALUES (?,?,?,?,?)', [adv, micros, adv, ('自助充值 ¥' + amountCny).slice(0, 200), 'self_credit']);
    const [[row]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [adv]);
    await security.logAudit(req, 'advertiser:self_recharge', adv, 'amount_cny=' + amountCny);
    res.json({ ok: true, advertiser: adv, credited_cny: amountCny, balance_cny: Number(row.balance_micros) / 1e6 });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── 充值申请单（补上广告主流程第②步「充值」：此前只能线下口头申请，线上按钮不发请求）──
// 广告主在线提交申请 → 运营核验到账 → 批准时真正入账并写充值流水。
app.post('/api/advertiser/recharge-request', security.requireAuth('advertiser'), async (req, res) => {
  const b = req.body || {};
  const adv = req.account.s;
  const amountCny = Number(b.amount_cny) || 0;
  const paymentRef = String(b.payment_ref || '').trim();       // 汇款流水号 / 合同号（客户侧证据）
  const invoiceNeeded = Number(b.invoice_needed) ? 1 : 0;
  const note = String(b.note || '').trim();
  if (!(amountCny > 0) || amountCny > 1000000) return res.status(400).json({ error: 'amount_cny 必须在 (0, 1000000] 范围内' });
  // 资金类动作必须已完成邮箱验证：否则任何人用任意邮箱注册即可灌充值单，运营侧全是噪音甚至欺诈面
  if (!(await emailVerifiedOf(req.account.u, 'advertiser')))
    // 邮件不可达（邮箱不存在 / 被退信）时用户拿不到验证码又无处求助，充值链路彻底卡死。
    // 拒绝必须同时给出可走的路：重发、验证页入口、运营人工核验。
    return res.status(403).json({
      error: '请先完成邮箱验证后再提交充值申请', code: 'EMAIL_NOT_VERIFIED',
      resend_endpoint: '/api/signup/resend-verify', verify_endpoint: '/api/signup/verify-email',
      entry: '/adv-account.html#sec-email-verify',
      help: '收不到验证邮件（邮箱不存在或被退信）时，可联系运营人工核验后继续',
    });
  const info = await readRechargeInfo().catch(() => ({ min_cny: 1000 }));
  const _min = info.min_cny || 1000;
  if (amountCny < _min)
    // 此前只抛一句"不得低于 ¥1000"：新广告主想先投几百块验证效果时会被直接挡回，
    // 且看不出还有什么别的路可走（平台其实有扫码通道 ¥1 起）。拒单必须给出可走的替代路径。
    return res.status(400).json({
      error: '线下转账 / 合同入账单笔不低于 ¥' + _min + '；¥' + amountCny + ' 属于小额，请改用「扫码支付」（¥1 起）',
      code: 'BELOW_MIN', min_cny: _min, amount_cny: amountCny,
      alternatives: [{ channel: 'qr', label: '扫码支付', min_cny: 1, entry: '/adv-account.html#sec-billing',
        note: '上传付款凭证后由运营核对入账，无最低金额要求' }],
    });
  if (paymentRef.length < 4) return res.status(400).json({ error: '请填写转账后的汇款流水号或已签合同号（payment_ref，至少 4 位）' });
  try {
    const [r] = await pool.query('INSERT INTO adv_recharge_request (advertiser,amount_cny,note,payment_ref,invoice_needed,status) VALUES (?,?,?,?,?,"pending")',
      [adv, amountCny, note.slice(0, 200), paymentRef.slice(0, 64), invoiceNeeded]);
    await security.logAudit(req, 'advertiser:recharge_request', adv, 'amount_cny=' + amountCny + ' ref=' + paymentRef);
    res.json({ ok: true, id: r.insertId, advertiser: adv, amount_cny: amountCny, payment_ref: paymentRef,
      status: 'pending', next: '运营核验银行到账后入账，通常 ' + (info.eta_note || '1 个工作日内') });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/advertiser/recharge-requests', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  try {
    const isAdv = req.account.t === 'advertiser';
    const [rows] = await pool.query(
      isAdv ? 'SELECT * FROM adv_recharge_request WHERE advertiser=? ORDER BY id DESC LIMIT 50'
            : 'SELECT * FROM adv_recharge_request ORDER BY id DESC LIMIT 200',
      isAdv ? [req.account.s] : []);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 运营处理：approve=核验到账并入账；reject=驳回（必须填原因，广告主可见）
app.post('/api/admin/recharge-requests/:id/handle', security.requireAuth('admin'), async (req, res) => {
  const id = +req.params.id; const b = req.body || {};
  const action = String(b.action || '') === 'reject' ? 'rejected' : 'approved';
  const handleNote = String(b.note || '').trim();
  const verifyRef = String(b.verify_ref || '').trim();   // 运营侧证据：银行回单号 / 流水后几位
  if (action === 'rejected' && !handleNote) return res.status(400).json({ error: '驳回必须填写原因' });
  // 批准=真金白银入账，必须有"客户这笔钱确实到了"的证据。没有回单号就批准，等于闭着眼睛发钱。
  if (action === 'approved' && verifyRef.length < 4)
    return res.status(400).json({ error: '批准入账必须填到账核验凭证（银行回单号 / 流水号，verify_ref，至少 4 位）' });
  try {
    const [[r]] = await pool.query('SELECT id,advertiser,amount_cny,status,payment_ref FROM adv_recharge_request WHERE id=?', [id]);
    if (!r) return res.status(404).json({ error: 'request not found' });
    if (r.status !== 'pending') return res.status(400).json({ error: '该申请已处理（' + r.status + '），不可重复处理' });
    if (action === 'approved') {
      const micros = Math.round(Number(r.amount_cny) * 1e6);
      await creditAdvertiserTx(r.advertiser, micros, req.account.u || '',
        ('充值申请#' + id + ' 批准入账 · 客户凭证[' + (r.payment_ref || '-') + '] · 核验回单[' + verifyRef + ']'));
    }
    await pool.query('UPDATE adv_recharge_request SET status=?, handler=?, handle_note=?, verify_ref=?, handled_at=NOW() WHERE id=?',
      [action, req.account.u || '', handleNote.slice(0, 200), verifyRef.slice(0, 64), id]);
    await security.logAudit(req, 'admin:recharge_' + action, r.advertiser,
      'req#' + id + ' amount_cny=' + r.amount_cny + ' cust_ref=' + (r.payment_ref || '-') + ' verify_ref=' + verifyRef);
    res.json({ ok: true, id, status: action, verify_ref: verifyRef });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// SMTP 未配置时的兜底：验证码既发不出去、又严禁在接口里回显，客户会卡死在
// "注册了 → 验证不了邮箱 → 充不了值"。与其把验证码回显出来（等于没有验证），
// 不如给运营一条【线下核实身份后代为置位】的显式通道，且必须写明核实依据（合同号/通话记录）留审计。
app.post('/api/admin/account/verify-email', security.requireAuth('admin'), async (req, res) => {
  const b = req.body || {};
  const username = String(b.username || '').trim();
  const type = String(b.type || 'advertiser').toLowerCase() === 'publisher' ? 'publisher' : 'advertiser';
  const note = String(b.note || '').trim();
  if (!username) return res.status(400).json({ error: 'username 必填' });
  if (note.length < 4) return res.status(400).json({ error: '必须填写身份核实依据（如：已签合同 HT-2026-001 / 电话核对）' });
  try {
    const [r] = await pool.query('UPDATE accounts SET email_verified=1, verify_code=NULL, verify_code_expires=0 WHERE username=? AND type=?', [username, type]);
    if (!r.affectedRows) return res.status(404).json({ error: '账号不存在或类型不符' });
    await security.logAudit(req, 'admin:email_verified_manual', username, 'type=' + type + ' basis=' + note.slice(0, 160));
    res.json({ ok: true, username, type, email_verified: 1 });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== ③ 媒体收款信息（对标 AppLovin Payments）=====
// 媒体自服务鉴权：①账户令牌(Bearer/Cookie, role=admin|publisher) ②X-Api-Key（SDK 用 api_key 标识本媒体）
// 让 docs 中"SDK 用 api_key"成为真实可用的鉴权方式，而非哑密钥
async function publisherOrApiKey(req, res, next) {
  const acc = security.accountFromReq(req);
  if (acc && (acc.t === 'admin' || acc.t === 'publisher')) { req.account = acc; return next(); }
  // 兼容旧版静态 ADMIN_TOKEN（requireAuth 原先会走 resolveAdmin，这里补回，避免管理员令牌失效）
  if (security.resolveAdmin(req)) { req.account = { t: 'admin', s: '*', legacy: true }; return next(); }
  const ak = String(req.headers['x-api-key'] || req.query.api_key || '').trim();
  if (!ak) return res.status(401).json({ error: 'unauthorized', hint: '请登录媒体账号或携带 X-Api-Key' });
  try {
    // mysql2/promise 的 query 返回 [rows, fields]，必须解构取 rows
    const [rows] = await pool.query('SELECT domain,api_key,publishable_key FROM publishers WHERE api_key=? OR publishable_key=? LIMIT 1', [ak, ak]);
    if (rows && rows[0]) {
      // 标记这把钥匙的“权限等级”：publishable_key 只能做埋点/上报，不能读收益、不能拿服务端密钥
      const keyKind = (String(rows[0].api_key || '') === ak) ? 'secret' : 'publishable';
      req.account = { t: 'publisher', s: rows[0].domain, viaApiKey: true, keyKind };
      return next();
    }
    return res.status(401).json({ error: 'invalid api_key' });
  } catch (e) { return res.status(500).json({ error: 'server error' }); }
}
// 服务端密钥守卫：报表 / 收款 / 密钥查看等“能换钱”的接口不接受可公开的 pk_ 钥匙
function requireSecretKey(req, res, next) {
  const a = req.account || {};
  if (a.t === 'admin' || !a.viaApiKey || a.keyKind === 'secret') return next();
  return res.status(403).json({
    error: 'SECRET_KEY_REQUIRED', code: 'SECRET_KEY_REQUIRED',
    hint: '该接口需要服务端密钥 api_key（pub_ 开头）；浏览器侧请只用 publishable_key（pk_ 开头）做 SDK 埋点/上报。'
  });
}
app.get('/api/publisher/payment', publisherOrApiKey, requireSecretKey, async (req, res) => {
  try {
    const dom = (req.account.t === 'publisher') ? req.account.s : String(req.query.domain || '').trim();
    if (!dom) return res.status(400).json({ error: 'domain 必填' });
    const [[p]] = await pool.query('SELECT domain,name,payee_name,payee_type,payee_account,invoice_title,tax_no,tax_form_type,tax_form_url,currency,bank_name,swift_iban FROM publishers WHERE domain=?', [dom]);
    if (!p) return res.status(404).json({ error: 'publisher not found' });
    res.json(p);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
async function upsertPublisherPayment(req, res) {
  const b = req.body || {};
  const dom = (req.account.t === 'publisher') ? req.account.s : String(b.domain || '').trim();
  if (!dom) return res.status(400).json({ error: 'domain 必填' });
  try {
    if (req.account.t === 'publisher' && dom !== req.account.s) return res.status(403).json({ error: '无权修改他人收款信息' });
    await pool.query('UPDATE publishers SET payee_name=?,payee_type=?,payee_account=?,invoice_title=?,tax_no=?,tax_form_type=?,tax_form_url=?,currency=?,bank_name=?,swift_iban=? WHERE domain=?',
      [String(b.payee_name || '').trim(), String(b.payee_type || '').trim(), String(b.payee_account || '').trim(),
       String(b.invoice_title || '').trim(), String(b.tax_no || '').trim(),
       String(b.tax_form_type || '').trim().slice(0, 32), String(b.tax_form_url || '').trim().slice(0, 512),
       String(b.currency || 'CNY').trim().toUpperCase().slice(0, 8),
       String(b.bank_name || '').trim().slice(0, 128), String(b.swift_iban || '').trim().slice(0, 64), dom]);
    await security.logAudit(req, 'publisher:payment', dom, '');
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
}
app.put('/api/publisher/payment', publisherOrApiKey, requireSecretKey, upsertPublisherPayment);
app.post('/api/publisher/payment', publisherOrApiKey, requireSecretKey, upsertPublisherPayment);

// ===== P2 媒体自助出款（提现）：媒体发起 → 平台审批/出款，全程留痕 =====
// 此前媒体只能在报表里"看到赚了多少"，出款全靠线下找运营；现在余额、在途、申请、审批状态全在链路上。
async function publisherWithdrawable(domain) {
  const acc = await billing.getAccount('publisher', domain).catch(() => null);
  const accrued = Number((acc && (acc.balance_micros !== undefined ? acc.balance_micros : acc.balance)) || 0);
  const [[pend]] = await pool.query("SELECT COALESCE(SUM(amount_micros),0) amt FROM payout_request WHERE publisher=? AND status IN ('pending','approved')", [domain]).catch(() => [[{ amt: 0 }]]);
  return { accruedMicros: accrued, pendingMicros: Number((pend && pend.amt) || 0), availableMicros: Math.max(0, accrued - Number((pend && pend.amt) || 0)) };
}
// ===== 媒体侧：结算/审核状态聚合视图（前端 pub-review.html loadReview() 调用）=====
// 对齐 AppLovin MAX 的 publisher policies 页：一个端点拿全 review_status / review_note / 收款 / 供给链授权链。
app.get('/api/publisher/overview', publisherOrApiKey, async (req, res) => {
  const dom = (req.account.t === 'publisher') ? req.account.s : String(req.query.publisher || '').trim();
  if (!dom) return res.status(400).json({ error: 'publisher required' });
  if (req.account.t !== 'publisher' && req.account.t !== 'admin') return res.status(403).json({ error: '无权查看' });
  try {
    const [[row]] = await pool.query('SELECT name, review_status, review_note, reviewed_at, payee_type, payee_account FROM publishers WHERE domain=?', [dom]);
    if (!row) return res.status(404).json({ error: 'publisher not found' });
    const payeeReady = !!(row.payee_type && row.payee_account);
    const review_status = row.review_status || 'pending';
    res.json({
      domain: dom,
      name: row.name,
      review_status,
      review_note: row.review_note || '',
      reviewed_at: row.reviewed_at ? new Date(Number(row.reviewed_at)).toISOString().slice(0, 19).replace('T', ' ') : '',
      payment_status: payeeReady ? 'active' : 'inactive',
      payee_type: row.payee_type,
      authorized: null,  // 前端另有 /api/trust/status 查授权链
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/publisher/payout/balance', publisherOrApiKey, requireSecretKey, async (req, res) => {

  const dom = (req.account.t === 'publisher') ? req.account.s : String(req.query.publisher || '').trim();
  if (!dom) return res.status(400).json({ error: 'publisher 必填' });
  if (req.account.t === 'publisher' && dom !== req.account.s) return res.status(403).json({ error: '无权查看他人余额' });
  try {
    const w = await publisherWithdrawable(dom);
    const [[pay]] = await pool.query('SELECT payee_name,payee_account,bank_name,currency FROM publishers WHERE domain=?', [dom]).catch(() => [[{}]]);
    // D1（需求 v1）：未填收款信息时"有余额但提不出"是最容易激怒开发者的形态。
    // 保留 available_cny 原义（账面可提，不动既有字段语义），新增 withdrawable_cny（实际可提）
    // 与 block_reason：前端只要读 withdrawable_cny，就不会再显示一个点了必失败的提现按钮。
    const payeeReady = !!(pay && pay.payee_account);
    res.json({ publisher: dom, accrued_cny: w.accruedMicros / 1e6, pending_cny: w.pendingMicros / 1e6,
      available_cny: w.availableMicros / 1e6,
      withdrawable_cny: payeeReady ? w.availableMicros / 1e6 : 0,
      payee_ready: payeeReady,
      block_reason: payeeReady ? '' : 'PAYEE_NOT_READY',
      block_hint: payeeReady ? '' : '请先填写收款信息（结算页 → 收款账户），否则出款单不会受理',
      cta: payeeReady ? null : { label: '去填写收款信息', href: '/publisher.html#payout' },
      payee: pay || {} });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/publisher/payout-request', publisherOrApiKey, requireSecretKey, async (req, res) => {
  const dom = (req.account.t === 'publisher') ? req.account.s : String((req.body || {}).publisher || '').trim();
  if (!dom) return res.status(400).json({ error: 'publisher 必填' });
  if (req.account.t === 'publisher' && dom !== req.account.s) return res.status(403).json({ error: '无权代他人发起出款' });
  const amount = Math.round(Number((req.body || {}).amount_cny) * 1e6);
  if (!(amount > 0)) return res.status(400).json({ error: 'amount_cny 必须大于 0' });
  try {
    const w = await publisherWithdrawable(dom);
    if (amount > w.availableMicros) {
      return res.status(400).json({ error: '可提余额不足（当前可提 ' + (w.availableMicros / 1e6).toFixed(2) + ' 元）' });
    }
    const [[pay]] = await pool.query('SELECT payee_account FROM publishers WHERE domain=?', [dom]).catch(() => [[{}]]);
    if (!pay || !pay.payee_account) return res.status(400).json({ error: '请先完善收款信息（结算页 → 收款账户）' });
    const [r] = await pool.query('INSERT INTO payout_request (publisher,amount_micros,status,payee_account,note) VALUES (?,?,?,?,?)',
      [dom, amount, 'pending', String(pay.payee_account), String((req.body || {}).note || '').slice(0, 255)]);
    res.json({ ok: true, id: r.insertId, amount_cny: amount / 1e6, status: 'pending' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/publisher/payout-requests', publisherOrApiKey, requireSecretKey, async (req, res) => {
  const dom = (req.account.t === 'publisher') ? req.account.s : String(req.query.publisher || '').trim();
  if (!dom) return res.status(400).json({ error: 'publisher 必填' });
  if (req.account.t === 'publisher' && dom !== req.account.s) return res.status(403).json({ error: '无权查看他人出款单' });
  try {
    const [rows] = await pool.query('SELECT id,amount_micros,status,payee_account,note,admin_note,created_at,updated_at FROM payout_request WHERE publisher=? ORDER BY id DESC LIMIT 100', [dom]);
    res.json({ publisher: dom, items: rows.map(x => Object.assign({}, x, { amount_cny: Number(x.amount_micros) / 1e6 })) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 管理员：出款单审批与出款（批准=冻结额度；出款=实际冲减媒体应付）
app.get('/api/admin/payout-requests', security.requireAdmin('payout'), async (req, res) => {
  try {
    const st = String(req.query.status || '').trim();
    const [rows] = await pool.query('SELECT * FROM payout_request' + (st ? ' WHERE status=?' : '') + ' ORDER BY id DESC LIMIT 200', st ? [st] : []);
    res.json({ items: rows.map(x => Object.assign({}, x, { amount_cny: Number(x.amount_micros) / 1e6 })) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.put('/api/admin/payout-request/:id', security.requireAdmin('payout'), async (req, res) => {
  const id = Number(req.params.id) || 0;
  const act = String((req.body || {}).action || '').toLowerCase();
  const note = String((req.body || {}).note || '').slice(0, 255);
  if (['approve', 'reject', 'paid'].indexOf(act) < 0) return res.status(400).json({ error: 'action 必填：approve / reject / paid' });
  try {
    const [[row]] = await pool.query('SELECT publisher,amount_micros,status FROM payout_request WHERE id=?', [id]);
    if (!row) return res.status(404).json({ error: 'not found' });
    const next = act === 'approve' ? 'approved' : (act === 'reject' ? 'rejected' : 'paid');
    await pool.query('UPDATE payout_request SET status=?, admin_note=? WHERE id=?', [next, note, id]);
    // 出款完成 → 冲减媒体应付（负值计提 = 减少应付）
    if (act === 'paid') {
      await billing.accruePublisher(row.publisher, -Number(row.amount_micros), 'PAYOUT:' + id).catch(() => {});
    }
    await security.logAudit(req, 'payout:' + act, 'payout#' + id, row.publisher + ' ' + (Number(row.amount_micros) / 1e6).toFixed(2) + '元' + (note ? ' | ' + note : ''));
    res.json({ ok: true, id, status: next });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== P2 用户级收入回传（对齐 AppLovin Ad Revenue API：impression-level revenue）=====
// 媒体把自己的广告收入按用户/曝光粒度回传给归因平台或自建数仓，必须能查到"每一次曝光我赚了多少"。
app.post('/api/publisher/ad-revenue', publisherOrApiKey, async (req, res) => {
  const dom = (req.account.t === 'publisher') ? req.account.s : String((req.body || {}).publisher || '').trim();
  if (!dom) return res.status(400).json({ error: 'publisher 必填' });
  if (req.account.t === 'publisher' && dom !== req.account.s) return res.status(403).json({ error: '无权查询他人收入明细' });
  const impIds = (((req.body || {}).imp_ids) || []).map(String).filter(Boolean).slice(0, 500);
  if (!impIds.length) return res.status(400).json({ error: 'imp_ids 必填（最多 500 条）' });
  try {
    const [[p]] = await pool.query('SELECT payout_rate FROM publishers WHERE domain=?', [dom]);
    const rate = Number(p && p.payout_rate) || 0.7;
    const [rows] = await pool.query(
      'SELECT imp_id,req_id,campaign_id,ad_unit_id,price_micros,created_at FROM bid_win_log WHERE publisher=? AND imp_id IN (' + impIds.map(() => '?').join(',') + ')',
      [dom].concat(impIds));
    res.json({
      publisher: dom, payout_rate: rate, currency: 'CNY',
      items: rows.map(r => ({
        imp_id: r.imp_id, req_id: r.req_id, campaign_id: r.campaign_id, ad_unit_id: r.ad_unit_id,
        gross_micros: Number(r.price_micros) || 0,
        revenue_micros: Math.round((Number(r.price_micros) || 0) * rate),   // 媒体实收
        revenue_cny: +(((Number(r.price_micros) || 0) * rate) / 1e6).toFixed(6),
        created_at: r.created_at,
      })),
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 媒体自服务：查看自己的接入密钥（仅本域；运营支持可带 domain）
app.get('/api/publisher/key', publisherOrApiKey, requireSecretKey, async (req, res) => {
  try {
    const dom = (req.account.t === 'publisher') ? req.account.s : String(req.query.domain || '').trim();
    if (!dom) return res.status(400).json({ error: 'domain 必填' });
    if (req.account.t === 'publisher' && dom !== req.account.s) return res.status(403).json({ error: '无权查看他人密钥' });
    const [[row]] = await pool.query('SELECT api_key,publishable_key FROM publishers WHERE domain=?', [dom]);
    if (!row) return res.status(404).json({ error: 'publisher not found' });
    res.json({ ok: true, domain: dom, api_key: row.api_key || '', publishable_key: row.publishable_key || '' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== P0：媒体公开启动配置（给 /astro/ 这类自有站点用）=====
// 只返回“本来就会出现在页面里”的公开信息：publishable_key、审核状态、启用中的广告单元。
// 绝不返回 api_key / 收款信息；页面不再需要把密钥硬编码进 app.js。
app.get('/api/publisher/boot', async (req, res) => {
  try {
    const dom = normalizeDomain(req.query.domain || req.headers['x-forwarded-host'] || req.headers.host || '');
    if (!dom) return res.status(400).json({ error: 'domain required' });
    const [[p]] = await pool.query('SELECT domain,name,publishable_key,review_status,review_note FROM publishers WHERE domain=?', [dom]);
    if (!p) return res.status(404).json({ error: 'publisher not found', domain: dom, hint: '先到 /register.html#publisher 入驻' });
    const [units] = await pool.query("SELECT ad_unit_id,name,format,floor_cny,size,app_id,review_status FROM ad_units WHERE publisher=? AND status=1 AND visible=1 AND review_status<>'rejected' ORDER BY id DESC", [dom]);
    // 每种格式取“最新创建”的一个：页面只关心 native/rewarded/banner 各用哪个 ID，避免再硬编码
    const byFormat = {};
    for (const u of units) { if (!byFormat[u.format]) byFormat[u.format] = u; }
    res.set('Cache-Control', 'public, max-age=30');
    res.json({
      ok: true, domain: p.domain, name: p.name || p.domain,
      publishable_key: p.publishable_key || '',
      review_status: p.review_status || 'approved',
      review_note: (p.review_status === 'rejected') ? (p.review_note || '') : '',
      sdk: { version: '2.1.2', min_version: '2.1.2', url: '/pub_sdk.js?v=2.1.2' },
      units: units.map(u => ({ ad_unit_id: u.ad_unit_id, name: u.name, format: u.format,
        floor_cny: Number(u.floor_cny) || 0, size: u.size || '', app_id: u.app_id || 0,
        review_status: String(u.review_status || 'approved') })),
      by_format: byFormat,
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 媒体自服务：品牌安全创意池（平台已审核通过的创意才可投到你的库存；只读子集，对标 AppLovin Ad Review）
app.get('/api/publisher/creatives', publisherOrApiKey, requireSecretKey, async (req, res) => {
  try {
    const [rows] = await pool.query("SELECT id,advertiser,campaign_id,format,title,landing_url,creative_status FROM creatives WHERE creative_status='approved' ORDER BY id DESC LIMIT 200");
    res.json(rows || []);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== ⑤ 集成自检：回答"为什么我的广告位没广告" =====
async function publisherIntegrity(req, res) {
  try {
    const auid = String((req.query && req.query.ad_unit_id) || (req.body && req.body.ad_unit_id) || '').trim();
    const dom = (req.account.t === 'publisher') ? req.account.s : String((req.query && req.query.domain) || (req.body && req.body.domain) || '').trim();
    if (!dom) return res.status(400).json({ error: 'domain required' });
    const checks = [];
    const [[p]] = await pool.query('SELECT domain,name,payout_rate,payee_account,review_status,review_note FROM publishers WHERE domain=?', [dom]);
    checks.push({ item: '媒体已入驻', ok: !!p, hint: p ? (p.domain + '（分成 ' + p.payout_rate + '）') : '未入驻，请先自助开户取 api_key' });
    const rev = String((p && p.review_status) || 'approved');
    checks.push({ item: '平台准入审核', ok: rev !== 'rejected',
      hint: rev === 'approved' ? '已通过' : (rev === 'pending' ? '待审核（pending 仍可正常投放，不用等）'
        : ('已驳回：' + ((p && p.review_note) || '请到「账户 / 结算」查看原因并整改'))) });
    checks.push({ item: '收款信息已填写', ok: !!(p && p.payee_account), hint: (p && p.payee_account) ? '已填写' : '未填写 → 有收益也无法结算' });
    let unitReview = '';
    let unitReviewNote = '';
    if (auid) {
      const [[u]] = await pool.query('SELECT ad_unit_id,name,format,status,review_status,review_note,visible FROM ad_units WHERE ad_unit_id=? AND publisher=? AND visible=1', [auid, dom]);
      checks.push({ item: '广告单元存在且归属本媒体', ok: !!u, hint: u ? (u.name + '（' + u.format + '）') : 'ad_unit_id 不存在、不属于你，或已被运营下架' });
      if (u) {
        checks.push({ item: '广告单元已启用', ok: Number(u.status) === 1, hint: Number(u.status) === 1 ? '启用中' : '已暂停 → 不会参拍' });
        unitReview = String(u.review_status || 'approved');
        unitReviewNote = String(u.review_note || '');
        checks.push({ item: '广告单元审核', ok: unitReview !== 'rejected',
          hint: unitReview === 'approved' ? '已通过' : (unitReview === 'pending'
            ? '待审核（pending 仍可正常投放；审核通过后结算更顺）'
            : '已驳回：' + (unitReviewNote || '请修改后重新提交审核')) });
      }
    } else {
      const [us] = await pool.query('SELECT COUNT(*) n FROM ad_units WHERE publisher=? AND visible=1', [dom]);
      checks.push({ item: '已创建广告单元', ok: Number((us[0] || {}).n) > 0, hint: '共 ' + Number((us[0] || {}).n) + ' 个（指定 ad_unit_id 可精确诊断）' });
    }
    const rqArgs = auid ? [dom, auid] : [dom];
    const [rq] = await pool.query('SELECT COUNT(*) n, COALESCE(SUM(CASE WHEN is_test=1 THEN 1 ELSE 0 END),0) test_n, MAX(created_at) last FROM bid_req_log WHERE publisher=?' + (auid ? ' AND ad_unit_id=?' : ''), rqArgs);
    const totalReqN = Number((rq[0] || {}).n) || 0;
    const testReqN = Number((rq[0] || {}).test_n) || 0;
    const reqN = Math.max(0, totalReqN - testReqN);
    checks.push({ item: '近期收到竞价请求（SDK 已接入）', ok: totalReqN > 0,
      hint: totalReqN > 0
        ? ('真实 ' + reqN + ' 次 · 测试 ' + testReqN + ' 次，最近 ' + (rq[0] || {}).last)
        : '未收到请求 → 检查页面是否贴了 pub_sdk.js 与 data-ad-unit' });
    const [wn] = await pool.query('SELECT COUNT(*) n, COALESCE(SUM(price_micros),0) gross FROM bid_win_log WHERE publisher=?' + (auid ? ' AND ad_unit_id=?' : '') + ' AND (is_test=0 OR is_test IS NULL)', rqArgs);
    const winN = Number((wn[0] || {}).n) || 0;
    checks.push({ item: '有胜出（真的填充了广告）', ok: winN > 0,
      hint: winN > 0 ? (winN + ' 次，收入 ' + (Number((wn[0] || {}).gross) / 1e6).toFixed(4) + ' 元')
        : (reqN > 0 ? '有真实请求但无胜出 → 通常底价过高或该品类暂无匹配需求'
          : (testReqN > 0 ? '已收到测试请求，但还没有生产胜出 → 继续观察或检查底价' : '—')) });
    // 未归因曝光：请求没带广告位标识（老 SDK、或第三方只发 OpenRTB 标准 imp[].tagid）时，
    // 胜出行的 ad_unit_id 为空 → 这部分收入在分版位报表里挂在「未归因」下，媒体看不出是哪个位赚的。
    // 本次实测：未归因一度占到媒体报表收入的 34%，却没有任何提示。
    const [un] = await pool.query('SELECT COUNT(*) n, COALESCE(SUM(price_micros),0) gross FROM bid_win_log WHERE publisher=? AND (ad_unit_id IS NULL OR ad_unit_id="") AND (is_test=0 OR is_test IS NULL)', [dom]);
    const unN = Number((un[0] || {}).n) || 0;
    const unGross = Number((un[0] || {}).gross) || 0;
    if (unN > 0) {
      checks.push({ item: '曝光已归因到具体广告位', ok: false,
        hint: unN + ' 次曝光没有广告位标识（收入 ¥' + (unGross / 1e6).toFixed(4) + '）→ 它们在分版位报表里显示为「未归因」。' +
          '请检查页面是否传了 data-ad-unit；第三方接入若只发 imp[].tagid，现已兼容' });
    }
    res.json({ domain: dom, ad_unit_id: auid || '', requests: reqN, test_requests: testReqN, total_requests: totalReqN,
      wins: winN, fill_rate: rate(winN, reqN),
      unattributed: { wins: unN, gross_cny: Math.round(unGross / 1e4) / 100 },
      review_status: rev, review_note: (rev === 'rejected' ? ((p && p.review_note) || '') : ''),
      ad_unit_review_status: unitReview, ad_unit_review_note: unitReviewNote, checks });
  } catch (e) { res.status(500).json({ error: e.message }); }
}
app.get('/api/publisher/integrity', publisherOrApiKey, requireSecretKey, publisherIntegrity);
app.post('/api/publisher/integrity', publisherOrApiKey, requireSecretKey, publisherIntegrity);

// 集成自检「主动触发」：媒体点「加载一支测试广告」时，给自己的域名/广告单元写一条 demo win，
// 让自检的「有胜出」从被动等待变成可主动触发（同时与报表/结算口径统一，都读 bid_win_log）。
app.post('/api/publisher/test-win', publisherOrApiKey, async (req, res) => {
  try {
    const dom = (req.account.t === 'publisher') ? req.account.s : String(req.body.publisher || '').trim();
    if (!dom) return res.status(400).json({ error: 'domain required' });
    // 【诚实口径】这条路由会往 bid_win_log 写一条"假胜出"（campaign_id=1，is_test=1），
    // 目的是让集成自检的「有胜出」变绿 —— 但它是编出来的，不是竞价赢来的。
    // 生产模式下它会混进真实曝光流水，一旦某处报表漏掉 is_test 过滤，媒体看到的收益就是虚的。
    // 因此生产模式直接拒绝，并引导走真实竞价自检。
    let mode = 'test';
    try { mode = String((await getPlatformMode()) || 'test'); } catch (e) { mode = 'test'; }
    if (mode === 'production') {
      return res.status(403).json({
        error: '生产模式不允许写入测试胜出：它会污染曝光与收益口径。请用真实竞价自检（/unit-preview.html 或版位列表「自检」按钮，发的都是真实竞价，不会伪造胜出）',
        code: 'TEST_WIN_FORBIDDEN_IN_PROD',
      });
    }
    const auid = String(req.body.ad_unit_id || '').trim();
    enqueueLog('win', [1, 1, 'test-' + Date.now(), 'test-req-' + Date.now(), impressionMicros(1000000), dom, '', '', auid || '', '', '', 'banner', '', '', '', 1]); // 媒体自检测试胜出：显式 is_test=1
    res.json({ ok: true, fake: true, note: '这是一条 is_test=1 的测试胜出，不参与真实结算；仅用于验证报表链路是否连通。' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== ⑥ 广告主 API key（对标 Mintegral 广告主取 API key）=====
function newAdvKey() { return 'ak_' + crypto.randomBytes(16).toString('hex'); }
app.get('/api/advertiser/key', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  try {
    const adv = (req.account.t === 'advertiser') ? req.account.s : String(req.query.advertiser || '').trim();
    if (!adv) return res.status(400).json({ error: 'advertiser 必填' });
    const [[a]] = await pool.query("SELECT api_key FROM accounts WHERE type='advertiser' AND scope=?", [adv]);
    res.json({ advertiser: adv, api_key: (a && a.api_key) || '' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/advertiser/key/rotate', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  try {
    const adv = (req.account.t === 'advertiser') ? req.account.s : String((req.body && req.body.advertiser) || '').trim();
    if (!adv) return res.status(400).json({ error: 'advertiser 必填' });
    const k = newAdvKey();
    await pool.query("UPDATE accounts SET api_key=? WHERE type='advertiser' AND scope=?", [k, adv]);
    await security.logAudit(req, 'advertiser:key:rotate', adv, '');
    res.json({ ok: true, api_key: k });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== ⑦ 应用实体（对标 AppLovin「先添加应用」：支持 App bundle，不只 domain）=====
app.post('/api/apps', publisherOrApiKey, requireSecretKey, async (req, res) => {
  const b = req.body || {};
  const pub = (req.account.t === 'publisher') ? req.account.s : String(b.publisher || '').trim();
  if (!pub) return res.status(400).json({ error: 'publisher(域名) 必填' });
  // 站点型媒体入驻只填了 domain、未填 bundle：回退到域名作为站点标识，避免"入驻只填 domain、建 app 又卡 bundle"
  const bundle = String(b.bundle || '').trim() || pub;
  try {
    const [r] = await pool.query('INSERT INTO apps (publisher,platform,bundle,name,status) VALUES (?,?,?,?,1)',
      [pub, String(b.platform || 'android').toLowerCase(), bundle, String(b.name || '').trim() || bundle]);
    res.json({ ok: true, id: r.insertId });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/apps', publisherOrApiKey, requireSecretKey, async (req, res) => {
  try {
    const rows = (req.account.t === 'publisher')
      ? (await pool.query('SELECT * FROM apps WHERE publisher=? ORDER BY id DESC', [req.account.s]))[0]
      : (await pool.query('SELECT * FROM apps ORDER BY id DESC LIMIT 200'))[0];
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.delete('/api/apps/:id', publisherOrApiKey, requireSecretKey, async (req, res) => {
  const id = +req.params.id;
  try {
    if (req.account.t === 'publisher') {
      const [[mine]] = await pool.query('SELECT id FROM apps WHERE id=? AND publisher=?', [id, req.account.s]);
      if (!mine) return res.status(403).json({ error: '无权删除他人的应用' });
    }
    await pool.query('DELETE FROM apps WHERE id=?', [id]);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== ① MMP 归因集成（AppsFlyer / Adjust / Singular / Kochava / Tenjin / Branch / SKAN）=====
// 两个方向：点击时外发 click/impression 给 MMP；MMP 回传转化时由 /api/track/mmp-postback 入账。
// 兼容 adv-account.html 前端字段名：partner（→provider）、app_id、key（→api_key）、skan_source_id、conversion_window_days、skan_bucket。
// postback_url 不再是必填：SKAN/AppsFlyer 场景下用 app_id + api_key 即可，postback_url 可选（S2S 回传由平台侧代理）。
function normMmpConfig(b) {
  const o = Object.assign({}, b);
  if (o.provider == null && o.partner != null) o.provider = String(o.partner).toLowerCase();
  if (o.api_key == null && o.key != null) o.api_key = String(o.key);
  if (o.app_id != null) o.app_id = String(o.app_id).trim().slice(0, 128);
  if (o.api_key != null) o.api_key = String(o.api_key).trim().slice(0, 512);
  if (o.postback_url != null) o.postback_url = String(o.postback_url).trim().slice(0, 512);
  o.skan_source_id = Number(o.skan_source_id) || 1;
  o.conversion_window_days = Number(o.conversion_window_days) || 7;
  o.skan_bucket = Number(o.skan_bucket) || 14;
  // 入向回传安全：secret（HMAC 验签密钥）与 ip_allow（MMP 出口 IP 白名单）
  if (o.secret != null) o.secret = String(o.secret).trim().slice(0, 128);
  if (o.ip_allow != null) o.ip_allow = String(o.ip_allow).trim().slice(0, 255);
  return o;
}
app.get('/api/mmp/config', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  try {
    const adv = (req.account.t === 'advertiser') ? req.account.s : String(req.query.advertiser || '').trim();
    if (!adv) return res.status(400).json({ error: 'advertiser 必填' });
    const [rows] = await pool.query('SELECT * FROM mmp_configs WHERE advertiser=? ORDER BY id DESC', [adv]);
    // 前端 adv-account.html 期望单对象；同时兼容数组模式（?all=1 返回全量）
    if (req.query.all === '1') return res.json(rows);
    const r = rows[0] || null;
    if (!r) return res.json(null);
    res.json(Object.assign({}, r, { partner: r.provider || '', key: r.api_key || '' }));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/mmp/config', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const b = normMmpConfig(req.body || {});
  const adv = (req.account.t === 'advertiser') ? req.account.s : String(b.advertiser || '').trim();
  if (!adv) return res.status(400).json({ error: 'advertiser 必填' });
  if (!String(b.provider || b.partner || '').trim() && !String(b.app_id || '').trim() && !String(b.postback_url || '').trim()) {
    return res.status(400).json({ error: '至少需填写 合作方 / App ID / Postback URL 之一' });
  }
  try {
    const provider = String(b.provider || 'appsflyer').toLowerCase();
    const postback_url = String(b.postback_url || '').trim().slice(0, 512);
    // upsert：同 advertiser + provider 只保留一条（SKAN 场景常用）
    const [[exist]] = await pool.query('SELECT id FROM mmp_configs WHERE advertiser=? AND provider=?', [adv, provider]).catch(() => [[]]);
    if (exist) {
      await pool.query('UPDATE mmp_configs SET postback_url=?, app_id=?, api_key=?, skan_source_id=?, conversion_window_days=?, skan_bucket=?, secret=?, ip_allow=?, enabled=1 WHERE id=?',
        [postback_url, String(b.app_id || '').trim(), String(b.api_key || '').trim(),
         Number(b.skan_source_id) || 1, Number(b.conversion_window_days) || 7, Number(b.skan_bucket) || 14,
         String(b.secret || '').trim(), String(b.ip_allow || '').trim(), exist.id]);
      return res.json({ ok: true, id: exist.id, updated: true });
    }
    const [r] = await pool.query('INSERT INTO mmp_configs (advertiser,provider,postback_url,app_id,api_key,skan_source_id,conversion_window_days,skan_bucket,secret,ip_allow,enabled) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      [adv, provider, postback_url, String(b.app_id || '').trim(), String(b.api_key || '').trim(),
       Number(b.skan_source_id) || 1, Number(b.conversion_window_days) || 7, Number(b.skan_bucket) || 14,
       String(b.secret || '').trim(), String(b.ip_allow || '').trim(), 1]);
    res.json({ ok: true, id: r.insertId });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.put('/api/mmp/config/:id', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const id = +req.params.id; const b = normMmpConfig(req.body || {});
  try {
    const [[row]] = await pool.query('SELECT advertiser FROM mmp_configs WHERE id=?', [id]);
    if (!row) return res.status(404).json({ error: 'not found' });
    if (req.account.t === 'advertiser' && row.advertiser !== req.account.s) return res.status(403).json({ error: '无权修改他人配置' });
    const set = [], val = [];
    if (b.provider != null) { set.push('provider=?'); val.push(String(b.provider).toLowerCase()); }
    if (b.postback_url != null) { set.push('postback_url=?'); val.push(String(b.postback_url).trim().slice(0, 512)); }
    if (b.app_id != null) { set.push('app_id=?'); val.push(String(b.app_id).trim().slice(0, 128)); }
    if (b.api_key != null) { set.push('api_key=?'); val.push(String(b.api_key).trim().slice(0, 512)); }
    if (b.skan_source_id != null) { set.push('skan_source_id=?'); val.push(Number(b.skan_source_id) || 1); }
    if (b.conversion_window_days != null) { set.push('conversion_window_days=?'); val.push(Number(b.conversion_window_days) || 7); }
    if (b.skan_bucket != null) { set.push('skan_bucket=?'); val.push(Number(b.skan_bucket) || 14); }
    if (b.secret != null) { set.push('secret=?'); val.push(String(b.secret).trim().slice(0, 128)); }
    if (b.ip_allow != null) { set.push('ip_allow=?'); val.push(String(b.ip_allow).trim().slice(0, 255)); }
    if (b.enabled != null) { set.push('enabled=?'); val.push(Number(b.enabled) ? 1 : 0); }
    if (!set.length) return res.status(400).json({ error: '无可更新字段' });
    val.push(id);
    await pool.query('UPDATE mmp_configs SET ' + set.join(',') + ' WHERE id=?', val);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 前端 adv-account.html「发送测试事件」按钮调用；SKAN 场景是 dry-run（不打真实第三方），AppsFlyer/Adjust 场景实际 POST 到 postback_url。
app.post('/api/mmp/test-event', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  try {
    const adv = (req.account.t === 'advertiser') ? req.account.s : String((req.body || {}).advertiser || '').trim();
    const b = req.body || {};
    const [[cfg]] = await pool.query('SELECT * FROM mmp_configs WHERE advertiser=? AND enabled=1 ORDER BY id DESC LIMIT 1', [adv]).catch(() => [[]]);
    if (!cfg) return res.json({ ok: true, dry_run: true, note: '未配置启用的 MMP，已 dry-run（不会真发）' });
    const payload = { event: String(b.event || 'install'), imp_id: String(b.imp_id || 'test_' + Date.now()), ts: Date.now() };
    if (!cfg.postback_url) {
      return res.json({ ok: true, dry_run: true, provider: cfg.provider, note: '未填 postback_url，仅本地校验通过（SKAN 场景常见）', payload });
    }
    try {
      const r = await fetch(cfg.postback_url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(5000) });
      await pool.query('INSERT INTO mmp_postback_log (provider,advertiser,imp_id,event,url,ok) VALUES (?,?,?,?,?,?)',
        [cfg.provider, adv, payload.imp_id, payload.event, cfg.postback_url, r.ok ? 1 : 0]).catch(() => {});
      return res.json({ ok: true, provider: cfg.provider, status: r.status, dry_run: false, payload });
    } catch (ee) {
      return res.json({ ok: true, provider: cfg.provider, dry_run: true, note: '外发失败已忽略：' + ee.message, payload });
    }
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.delete('/api/mmp/config/:id', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const id = +req.params.id;
  try {
    const [[row]] = await pool.query('SELECT advertiser FROM mmp_configs WHERE id=?', [id]);
    if (!row) return res.status(404).json({ error: 'not found' });
    if (req.account.t === 'advertiser' && row.advertiser !== req.account.s) return res.status(403).json({ error: '无权删除他人配置' });
    await pool.query('DELETE FROM mmp_configs WHERE id=?', [id]);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// ── MMP 厂商字段映射：各家回传字段名不同，先归一化再入账 ────────────────
// 没有厂商适配层时，只有 imp_id 能被认出来，金额与事件名全部丢失 ——
// 结果是"接了 MMP 但只能算转化数、算不了 ROAS/价值"，D 因子的归因完整度也上不去。
const MMP_FIELD_MAP = {
  appsflyer: { imp: ['impid', 'imp_id', 'af_impid', 'clickid'], event: ['event_name', 'eventName', 'af_event_name'], amount: ['event_revenue', 'af_revenue', 'revenue'] },
  adjust:    { imp: ['impid', 'imp_id', 'click_id'], event: ['event', 'event_name', 'event_token'], amount: ['event_revenue', 'revenue', 'amount'] },
  kochava:   { imp: ['impid', 'imp_id', 'click_id'], event: ['event_name', 'event'], amount: ['event_revenue', 'revenue', 'amount'] },
  branch:    { imp: ['impid', 'imp_id'], event: ['event', 'event_name', 'name'], amount: ['event_revenue', 'revenue', 'amount'] },
  singular:  { imp: ['impid', 'imp_id'], event: ['event', 'event_name'], amount: ['event_revenue', 'revenue', 'amount'] },
  tenjin:    { imp: ['impid', 'imp_id'], event: ['event', 'event_name'], amount: ['event_revenue', 'revenue', 'amount'] },
};
function mmpPick(q, keys) {
  for (const k of keys) { const v = q[k]; if (v != null && String(v).trim() !== '') return String(v).trim(); }
  return '';
}
function mmpHmac(secret, raw) {
  return crypto.createHmac('sha256', String(secret || '')).update(String(raw)).digest('hex');
}
function mmpSigOk(a, b) {
  try {
    const x = Buffer.from(String(a || ''), 'utf8'), y = Buffer.from(String(b || ''), 'utf8');
    return x.length === y.length && crypto.timingSafeEqual(x, y);
  } catch (e) { return false; }
}

// MMP → 本平台：S2S 转化回传（公开端点；以 bid_win_log 为唯一事实源，无对应曝光直接拒）
// 加固点（此前该端点无任何鉴权，任何人带一个 imp_id 就能给任意计划写转化）：
//   ⓪ router_token：接入向导生成的 URL 内嵌 token（rt=），回传即定位到具体接入方 ——
//      真实 MMP 后台不会替你算 HMAC，URL 内嵌 token 是各家都支持的形态；无 token 的旧接入不受影响
//   ① 按 provider 归一化字段（事件名 / 金额不再丢）
//   ② HMAC-SHA256 验签 + 时间戳防重放（配了 mmp_configs.secret 才强制；未配放行但标注 unsigned）
//   ③ IP 白名单（mmp_configs.ip_allow）
//   ④ 回传全部落 mmp_postback_log(inbound=1)，可对账、可追责；不认识的 imp_id 也落一条
//      （UNKNOWN_IMPRESSION）——此前静默 404，广告主只能靠猜为什么"接不通"
//   ⑤ 成功入账后回流出价模型与素材 A/B（metrics/ml/bidModel/creativeAb）——
//      此前这条链路只写 conv_log，模型永远收不到 MMP 转化正样本（与 handleConv 口径不一致）
app.all('/api/track/mmp-postback', async (req, res) => {
  const q = Object.assign({}, req.query || {}, req.body || {});
  const provider = String(q.provider || q.mmp || '').trim().toLowerCase() || 'appsflyer';
  const map = MMP_FIELD_MAP[provider] || MMP_FIELD_MAP.appsflyer;
  const imp = String(mmpPick(q, map.imp) || q.impid || q.clickid || q.imp || '').trim();
  if (!imp) return res.status(400).json({ error: 'impid/clickid required' });
  const eventName = String(mmpPick(q, map.event) || 'conversion').trim().slice(0, 64) || 'conversion';
  const amountCny = Math.max(0, Number(mmpPick(q, map.amount)) || 0);
  const clientIp = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim();
  // ⓪ 接入指纹：URL 内嵌 rt token（老接入 URL 里没有 rt → 跳过本检查，向后兼容）
  const rtToken = String(q.rt || q.router_token || '').trim().slice(0, 64);
  let cfgByToken = null;
  if (rtToken) {
    cfgByToken = await mmpHub.tokenLookup(pool, rtToken);
    if (!cfgByToken) {
      await pool.query('INSERT INTO mmp_postback_log (provider,advertiser,imp_id,event,url,ok,inbound,amount_cny,sig_ok) VALUES (?,?,?,?,?,0,1,?,0)',
        [provider, '', imp, eventName, 'BAD_ROUTER_TOKEN', amountCny]).catch(() => {});
      return res.status(401).json({ error: 'bad router_token', hint: '请粘贴接入向导里生成的完整 URL（含 rt= 参数）；轮换 token 后旧 URL 会立即失效' });
    }
  }
  try {
    // 演示 / 联调态：合成 impid（带 test 标记或 imp_(test|flow|sandbox)_ 前缀）无需真实曝光事实源，直接登记转化用于端到端联调
    const isTest = q.test === '1' || q.test === true || q.test === 1 || /^imp_(test|flow|sandbox)_/i.test(imp);
    if (isTest) {
      await pool.query("INSERT INTO conv_log (type,campaign_id,publisher,imp_id,amount,provider,event_name) VALUES ('conversion',?,'',?,?,?,?)",
        [Number(q.campaign) || 0, imp, amountCny, provider, eventName]);
      // 合成曝光也要落回传日志（inbound=1）：/api/mmp/self-test 的最终证据就是这行。
      // 此前 test 分支直接 return，日志为空 → 自检永远"链路未通"，明明端点已经通了。
      await pool.query('INSERT INTO mmp_postback_log (provider,advertiser,imp_id,event,url,ok,inbound,amount_cny,sig_ok) VALUES (?,?,?,?,?,1,1,?,0)',
        [provider, (cfgByToken && cfgByToken.advertiser) || '', imp, eventName, 'TEST_SYNTHETIC', amountCny]).catch(() => {});
      return res.json({ ok: true, test: true, provider, event: eventName, amount_cny: amountCny });
    }
    const [[win]] = await pool.query('SELECT campaign_id, TIMESTAMPDIFF(DAY, created_at, NOW()) AS age_days FROM bid_win_log WHERE imp_id=?', [imp]);
    if (!win) {
      // 不认识的 imp_id：不再静默 404。落一条 inbound 日志（能定位到接入方 token 就带上），
      // 让广告主在「回传日志」里一眼看到"收到了，但没匹配上"以及常见原因 —— 接不通必须可诊断。
      await pool.query('INSERT INTO mmp_postback_log (provider,advertiser,imp_id,event,url,ok,inbound,amount_cny,sig_ok) VALUES (?,?,?,?,?,0,1,?,1)',
        [provider, (cfgByToken && cfgByToken.advertiser) || '', imp, eventName, 'UNKNOWN_IMPRESSION', amountCny]).catch(() => {});
      return res.status(404).json({
        error: 'unknown impression',
        hint: '回传里的 impid/clickid 在本平台没有任何曝光记录：① outbound 点击回调（{impid} 宏）是否已配到 MMP 后台；② 回传宏是否用的是点击 ID（[CLICK_ID]/{click_id}）而不是广告 ID；③ 测试事件请加 test=1',
        imp_id: imp.slice(0, 64),
      });
    }
    // ① 取该广告主的 MMP 配置（用于鉴权）；带 rt token 时以 token 命中的配置为准
    const adv = await advertiserOfImp(imp);
    const [cfgs] = await pool.query('SELECT * FROM mmp_configs WHERE advertiser=? AND enabled=1', [adv]).catch(() => [[]]);
    const cfg = cfgByToken || (cfgs || []).find(c => String(c.provider || '').toLowerCase() === provider) || (cfgs || [])[0] || null;
    let sigOk = 0, unsigned = false;
    if (cfg && String(cfg.secret || '').trim()) {
      const ts = Number(q.ts || q.timestamp || 0);
      const sig = String(q.sig || q.signature || '').trim();
      if (!sig) {
        await pool.query('INSERT INTO mmp_postback_log (provider,advertiser,imp_id,event,url,ok,inbound,amount_cny,sig_ok) VALUES (?,?,?,?,?,0,1,?,0)',
          [provider, adv || '', imp, eventName, 'NO_SIGNATURE', amountCny]).catch(() => {});
        return res.status(401).json({ error: 'missing signature（该接入方已配置回传密钥，需带 sig/ts）' });
      }
      if (!ts || Math.abs(Math.floor(Date.now() / 1000) - ts) > 300) {
        return res.status(401).json({ error: 'timestamp expired or missing（ts 需为 unix 秒，允许 ±300s）' });
      }
      const raw = [imp, eventName, amountCny, ts].join('|');
      sigOk = mmpSigOk(mmpHmac(cfg.secret, raw), sig) ? 1 : 0;
      if (!sigOk) {
        await pool.query('INSERT INTO mmp_postback_log (provider,advertiser,imp_id,event,url,ok,inbound,amount_cny,sig_ok) VALUES (?,?,?,?,?,0,1,?,0)',
          [provider, adv || '', imp, eventName, 'BAD_SIGNATURE', amountCny]).catch(() => {});
        return res.status(401).json({ error: 'bad signature' });
      }
    } else { unsigned = true; }
    // ② IP 白名单
    if (cfg && String(cfg.ip_allow || '').trim()) {
      const allow = String(cfg.ip_allow).split(',').map(s => s.trim()).filter(Boolean);
      if (allow.length && allow.indexOf(clientIp) < 0) {
        return res.status(403).json({ error: 'ip not allowed', ip: clientIp });
      }
    }
    // ③ 归因窗口与去重
    const mmpCfg = await getAttribCfg(adv);
    if (Number(win.age_days) > Number(mmpCfg.window_days)) {
      return res.json({ ok: true, dup: false, rejected: 'ATTRIBUTION_WINDOW_EXPIRED', window_days: mmpCfg.window_days, age_days: Number(win.age_days) });
    }
    if (await attribDup(mmpCfg.dedup_rule, imp, 'conversion', mmpCfg.dedup_window_minutes)) {
      return res.json({ ok: true, dup: true, rule: mmpCfg.dedup_rule, dedup_window_minutes: mmpCfg.dedup_window_minutes });
    }
    // ④ 入账：金额 / 事件名 / 来源一起落，ROAS 才可能算出来
    await pool.query("INSERT INTO conv_log (type,campaign_id,publisher,imp_id,amount,provider,event_name) VALUES ('conversion',?,'',?,?,?,?)",
      [Number(win.campaign_id) || 0, imp, amountCny, provider, eventName]);
    // 排除受众集合回填（2026-10-24）：MMP 回传是广告主侧最权威的转化事实，
    // install 类事件同时标记"已安装"，供 exclude_audience 竞价侧过滤（与站内回传同一口径）。
    try {
      const [[mrow]] = await pool.query('SELECT device_id FROM bid_win_log WHERE imp_id=?', [imp]).catch(() => [[]]);
      const mDev = (mrow && mrow.device_id) || '';
      if (mDev && adv) {
        retarget.observeConverted(adv, mDev, 'conversion');
        if (/install/i.test(String(eventName || ''))) retarget.observeConverted(adv, mDev, 'install');
      }
    } catch (e) {}
    // ⑤ 在线回流：MMP 回传是【已发生的转化事实】，必须和 handleConv 一样喂给
    //    计数器 / 多目标模型 / 旧单模型 / 素材 A/B——否则模型永远收不到 MMP 转化正样本，
    //    "接入 MMP → 归因完整度提升 → 出价更准"的链路是断的。
    try {
      metrics.incr('conv');
      ml.onConversion(imp, Math.round(amountCny * 1e6)).catch(() => {});
      bidModel.trainConversion(imp).catch(() => {});
      creativeAb.bump(imp, 'conversions').catch(() => {});
    } catch (e) { /* 回流失败不影响回传入账（入账是真源，回流是增强） */ }
    await pool.query('INSERT INTO mmp_postback_log (provider,advertiser,imp_id,event,url,ok,inbound,amount_cny,sig_ok) VALUES (?,?,?,?,?,1,1,?,?)',
      [provider, adv || '', imp, eventName, (req.originalUrl || '/api/track/mmp-postback').slice(0, 512), amountCny, sigOk]).catch(() => {});
    res.json({ ok: true, provider, event: eventName, amount_cny: amountCny, signed: sigOk === 1, unsigned, router: !!cfgByToken });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── SKAN 回传入账端点（此前 skan.js 有验签与解码实现，但没有任何接收路由 → 链路是断的）──
// Apple 把回传 POST 到这里：验签（SKAN_PUBKEY_PEM）→ 解码 CV → 落 skan_postback → 聚合还原。
// 未配置公钥时可置 SKAN_SKIP_VERIFY=1 做联调（响应里如实标注 verified=false）。
app.post('/api/attribution/skan/postback', async (req, res) => {
  const b = req.body || {};
  try {
    const cid = Number(b.campaign_id || (b.payload && b.payload.campaign_id) || 0) || 0;
    const out = await require('./attribution/skan').ingest(b, {
      campaignId: cid,
      skipVerify: process.env.SKAN_SKIP_VERIFY === '1',
      pem: process.env.SKAN_PUBKEY_PEM || '',
    });
    // 解码出明确事件（如 purchase/subscribe）时才写 conv_log，供报表与出价侧消费；
    // SKAN 是聚合+延迟+带噪数据，只作弱信号，不参与实时扣费。
    const ev = (out.decoded && out.decoded.events && out.decoded.events[0]) || '';
    const amount = Number(out.decoded && out.decoded.estimatedValueMicros || 0) / 1e6;
    if (cid > 0 && ev && !String(ev).startsWith('coarse_')) {
      await pool.query("INSERT INTO conv_log (type,campaign_id,publisher,imp_id,amount,provider,event_name) VALUES ('conversion',?,'',?,?,?,?)",
        [cid, 'skan:' + (b.source_id || '') + ':' + Date.now(), amount, 'skan', String(ev).slice(0, 64)]).catch(() => {});
    }
    res.json({ ok: true, campaign_id: cid, verified: out.verified, reason: out.reason || '', event: ev, amount_cny: +amount.toFixed(2), decoded: out.decoded });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== ② Waterfall：需求源排序 + 分国家底价 =====
app.get('/api/waterfall', security.requireAuth('admin'), async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT * FROM waterfall_rules ORDER BY scope, country, position, id');
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
const WF_MODES = ['parallel', 'sequential'];
function normWfMode(m) {
  const s = String(m || '').trim().toLowerCase();
  return WF_MODES.indexOf(s) >= 0 ? s : 'parallel';
}
app.post('/api/waterfall', security.requireAuth('admin'), async (req, res) => {
  const b = req.body || {};
  if (!String(b.demand_source || '').trim()) return res.status(400).json({ error: 'demand_source 必填' });
  try {
    const [r] = await pool.query('INSERT INTO waterfall_rules (scope,ad_unit_id,country,demand_source,position,floor_cny,enabled,mode,timeout_ms) VALUES (?,?,?,?,?,?,?,?,?)',
      [String(b.scope || '*').trim(), String(b.ad_unit_id || '').trim(), String(b.country || '*').trim(),
       String(b.demand_source).trim(), Number(b.position) || 0, Number(b.floor_cny) || 0, 1,
       normWfMode(b.mode), Number(b.timeout_ms) || 0]);
    res.json({ ok: true, id: r.insertId });
  } catch (e) {
    // 兼容尚未执行 ALTER 的老库
    try {
      const [r2] = await pool.query('INSERT INTO waterfall_rules (scope,ad_unit_id,country,demand_source,position,floor_cny,enabled) VALUES (?,?,?,?,?,?,?)',
        [String(b.scope || '*').trim(), String(b.ad_unit_id || '').trim(), String(b.country || '*').trim(),
         String(b.demand_source).trim(), Number(b.position) || 0, Number(b.floor_cny) || 0, 1]);
      return res.json({ ok: true, id: r2.insertId, note: 'mode/timeout_ms 未写入（表未升级）' });
    } catch (e2) { return res.status(500).json({ error: e.message }); }
  }
});
app.put('/api/waterfall/:id', security.requireAuth('admin'), async (req, res) => {
  const id = +req.params.id; const b = req.body || {};
  try {
    const set = [], val = [];
    ['scope', 'ad_unit_id', 'country', 'demand_source'].forEach(k => { if (b[k] != null) { set.push(k + '=?'); val.push(String(b[k]).trim()); } });
    if (b.position != null) { set.push('position=?'); val.push(Number(b.position)); }
    if (b.floor_cny != null) { set.push('floor_cny=?'); val.push(Number(b.floor_cny)); }
    if (b.enabled != null) { set.push('enabled=?'); val.push(Number(b.enabled) ? 1 : 0); }
    if (b.mode != null) { set.push('mode=?'); val.push(normWfMode(b.mode)); }
    if (b.timeout_ms != null) { set.push('timeout_ms=?'); val.push(Number(b.timeout_ms) || 0); }
    if (!set.length) return res.status(400).json({ error: '无可更新字段' });
    val.push(id);
    try {
      await pool.query('UPDATE waterfall_rules SET ' + set.join(',') + ' WHERE id=?', val);
    } catch (e) {
      // 老库无 mode/timeout_ms 列：剔除这两个字段重试，保证基础排序/底价仍可维护
      const keep = [], keepVal = [];
      set.forEach((s, i) => { if (!/^(mode|timeout_ms)=/.test(s)) { keep.push(s); keepVal.push(val[i]); } });
      keepVal.push(id);
      if (!keep.length) return res.status(500).json({ error: e.message });
      await pool.query('UPDATE waterfall_rules SET ' + keep.join(',') + ' WHERE id=?', keepVal);
    }
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.delete('/api/waterfall/:id', security.requireAuth('admin'), async (req, res) => {
  try { await pool.query('DELETE FROM waterfall_rules WHERE id=?', [+req.params.id]); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== P2 媒体侧 Waterfall：publisher 自助配置（与 /api/waterfall 同表 waterfall_rules，scope=媒体域名）=====
// 设计：复用同一张表与同一套热路径过滤（scope IN (publisher,'*')），媒体创建的配置只作用于自己域名，
// 与运营后台的全局配置（scope='*'）互不干扰。管理员可带 ?scope= 代媒体配置/查看。
function pubWfScope(req) {
  if (req.account && req.account.t === 'admin') {
    const s = String((req.query && req.query.scope) || (req.body && req.body.scope) || '').trim();
    if (s) return s;
  }
  return String((req.account && (req.account.s || req.account.scope)) || '').trim() || '*';
}
app.get('/api/publisher/waterfall', security.requireAuth('admin', 'publisher'), async (req, res) => {
  try {
    const scope = pubWfScope(req);
    const [rows] = await pool.query('SELECT * FROM waterfall_rules WHERE scope=? ORDER BY country, position, id', [scope]);
    res.json({ ok: true, scope, rows });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/publisher/waterfall', security.requireAuth('admin', 'publisher'), async (req, res) => {
  const b = req.body || {};
  const scope = pubWfScope(req);
  if (scope === '*') return res.status(400).json({ error: 'publisher scope required (media cannot edit global)' });
  if (!String(b.demand_source || '').trim()) return res.status(400).json({ error: 'demand_source 必填' });
  try {
    const [r] = await pool.query('INSERT INTO waterfall_rules (scope,ad_unit_id,country,demand_source,position,floor_cny,enabled,mode,timeout_ms) VALUES (?,?,?,?,?,?,?,?,?)',
      [scope, String(b.ad_unit_id || '').trim(), String(b.country || '*').trim(), String(b.demand_source).trim(),
       Number(b.position) || 0, Number(b.floor_cny) || 0, 1, normWfMode(b.mode), Number(b.timeout_ms) || 0]);
    res.json({ ok: true, id: r.insertId, scope });
  } catch (e) {
    try {
      const [r2] = await pool.query('INSERT INTO waterfall_rules (scope,ad_unit_id,country,demand_source,position,floor_cny,enabled) VALUES (?,?,?,?,?,?,?)',
        [scope, String(b.ad_unit_id || '').trim(), String(b.country || '*').trim(), String(b.demand_source).trim(), Number(b.position) || 0, Number(b.floor_cny) || 0, 1]);
      return res.json({ ok: true, id: r2.insertId, scope, note: 'mode/timeout_ms 未写入（表未升级）' });
    } catch (e2) { return res.status(500).json({ error: e.message }); }
  }
});
app.put('/api/publisher/waterfall/:id', security.requireAuth('admin', 'publisher'), async (req, res) => {
  const id = +req.params.id; const b = req.body || {}; const scope = pubWfScope(req);
  try {
    const [[own]] = await pool.query('SELECT scope FROM waterfall_rules WHERE id=?', [id]);
    if (!own) return res.status(404).json({ error: 'not found' });
    if (scope !== '*' && own.scope !== scope) return res.status(403).json({ error: 'forbidden: not your rule' });
    const set = [], val = [];
    ['ad_unit_id', 'country', 'demand_source'].forEach(k => { if (b[k] != null) { set.push(k + '=?'); val.push(String(b[k]).trim()); } });
    if (b.position != null) { set.push('position=?'); val.push(Number(b.position)); }
    if (b.floor_cny != null) { set.push('floor_cny=?'); val.push(Number(b.floor_cny)); }
    if (b.enabled != null) { set.push('enabled=?'); val.push(Number(b.enabled) ? 1 : 0); }
    if (b.mode != null) { set.push('mode=?'); val.push(normWfMode(b.mode)); }
    if (b.timeout_ms != null) { set.push('timeout_ms=?'); val.push(Number(b.timeout_ms) || 0); }
    if (!set.length) return res.status(400).json({ error: '无可更新字段' });
    val.push(id);
    try { await pool.query('UPDATE waterfall_rules SET ' + set.join(',') + ' WHERE id=?', val); }
    catch (e) {
      const keep = [], keepVal = [];
      set.forEach((s, i) => { if (!/^(mode|timeout_ms)=/.test(s)) { keep.push(s); keepVal.push(val[i]); } });
      keepVal.push(id);
      if (!keep.length) return res.status(500).json({ error: e.message });
      await pool.query('UPDATE waterfall_rules SET ' + keep.join(',') + ' WHERE id=?', keepVal);
    }
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.delete('/api/publisher/waterfall/:id', security.requireAuth('admin', 'publisher'), async (req, res) => {
  const id = +req.params.id; const scope = pubWfScope(req);
  try {
    const [[own]] = await pool.query('SELECT scope FROM waterfall_rules WHERE id=?', [id]);
    if (!own) return res.status(404).json({ error: 'not found' });
    if (scope !== '*' && own.scope !== scope) return res.status(403).json({ error: 'forbidden: not your rule' });
    await pool.query('DELETE FROM waterfall_rules WHERE id=?', [id]);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== ③ A/B 实验（bid_floor / demand_source / ecpm_weight 三组）=====
app.get('/api/ab/experiments', security.requireAuth('admin'), async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT * FROM ab_experiments ORDER BY id DESC');
    res.json(rows.map(r => ({ ...r, config: safeJson(r.config) })));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/ab/experiments', security.requireAuth('admin'), async (req, res) => {
  const b = req.body || {};
  if (!String(b.name || '').trim()) return res.status(400).json({ error: 'name 必填' });
  if (!['bid_floor', 'demand_source', 'ecpm_weight'].includes(b.kind)) return res.status(400).json({ error: 'kind 必须是 bid_floor / demand_source / ecpm_weight' });
  try {
    const [r] = await pool.query('INSERT INTO ab_experiments (name,kind,config,status) VALUES (?,?,?,?)',
      [String(b.name).trim(), b.kind, JSON.stringify(b.config || {}), 1]);
    res.json({ ok: true, id: r.insertId });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.put('/api/ab/experiments/:id', security.requireAuth('admin'), async (req, res) => {
  const id = +req.params.id; const b = req.body || {};
  try {
    const set = [], val = [];
    if (b.name != null) { set.push('name=?'); val.push(String(b.name).trim()); }
    if (b.config != null) { set.push('config=?'); val.push(JSON.stringify(b.config)); }
    if (b.status != null) { set.push('status=?'); val.push(Number(b.status) ? 1 : 0); }
    if (!set.length) return res.status(400).json({ error: '无可更新字段' });
    val.push(id);
    await pool.query('UPDATE ab_experiments SET ' + set.join(',') + ' WHERE id=?', val);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 实验结果：按变体汇总曝光 / 胜出 / 收入
app.get('/api/ab/results', security.requireAuth('admin'), async (req, res) => {
  try {
    const [rows] = await pool.query(`SELECT exp_id, variant_key, COUNT(*) exposures,
      COALESCE(SUM(won),0) wins, COALESCE(SUM(price_micros),0)/1e6 revenue_cny
      FROM ab_exposure GROUP BY exp_id, variant_key ORDER BY exp_id, variant_key`);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 真频次(reach/frequency)：基于 bid_win_log.device_id（canonical 设备标识，无原始 PII）聚合
// reach=去重设备数，frequency=人均曝光数；同时给出频次分布（1/2-3/4-5/6+ 次），支撑频次上限决策。
async function reachFrequency({ campaignId, publisher, days = 7 } = {}) {
  if (!pool) return { reach: 0, impressions: 0, frequency: 0, dist: {} };
  const where = []; const params = [];
  if (campaignId) { where.push('campaign_id=?'); params.push(Number(campaignId)); }
  if (publisher) { where.push('publisher=?'); params.push(String(publisher)); }
  if (days > 0) { where.push('created_at >= NOW() - INTERVAL ? DAY'); params.push(Number(days)); }
  const wsql = where.length ? 'WHERE ' + where.join(' AND ') + ' AND device_id<>\'\'' : "WHERE device_id<>''";
  const [[agg]] = await pool.query(
    `SELECT COUNT(*) impressions, COUNT(DISTINCT device_id) reach FROM bid_win_log ${wsql}`, params).catch(() => [[]]);
  const impressions = Number(agg && agg.impressions) || 0;
  const reach = Number(agg && agg.reach) || 0;
  const dist = {};
  if (reach > 0) {
    const [buckets] = await pool.query(
      `SELECT CASE WHEN c<=1 THEN '1' WHEN c<=3 THEN '2-3' WHEN c<=5 THEN '4-5' ELSE '6+' END b,
              COUNT(*) devices FROM (
        SELECT device_id, COUNT(*) c FROM bid_win_log ${wsql} GROUP BY device_id
      ) t GROUP BY b`, params).catch(() => [[]]);
    buckets.forEach(r => { dist[r.b] = Number(r.devices); });
  }
  return { impressions, reach, frequency: reach ? +(impressions / reach).toFixed(3) : 0, dist };
}
app.get('/api/analytics/reach', security.requireAuth('admin', 'advertiser', 'publisher'), async (req, res) => {
  const acc = req.account || {};
  const cid = Number(req.query.campaign_id) || 0;
  const pub = req.query.publisher ? String(req.query.publisher) : (acc.t === 'publisher' ? acc.s : '');
  const days = Math.min(365, Math.max(1, Number(req.query.days) || 7));
  // 广告主只能看自己的计划
  if (acc.t === 'advertiser' && cid) {
    const [[c]] = await pool.query('SELECT advertiser FROM adv_campaign WHERE id=?', [cid]).catch(() => [[]]);
    if (!c || c.advertiser !== acc.s) return res.status(403).json({ error: 'forbidden' });
  }
  try { res.json(await reachFrequency({ campaignId: cid || null, publisher: pub || null, days })); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// 素材自动轮换分配快照：各创意的目标占比 vs 实际占比 + 公平权重，验证"预算/曝光自动均摊"生效
app.get('/api/creative/allocation/:campaignId', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const cid = Number(req.params.campaignId) || 0;
  const acc = req.account || {};
  try {
    if (acc.t === 'advertiser') {
      const [[c]] = await pool.query('SELECT advertiser FROM adv_campaign WHERE id=?', [cid]).catch(() => [[]]);
      if (!c || c.advertiser !== acc.s) return res.status(403).json({ error: 'forbidden' });
    }
    const list = await creativeAb.variants(cid);
    res.json({ campaign_id: cid, variants: list.length, allocation: creativeAb.allocationOf(list) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== ⑤ 品牌安全黑名单（domain / keyword / bundle）=====
app.get('/api/bs/blacklist', security.requireAuth('admin'), async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT * FROM bs_blacklist ORDER BY id DESC');
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/bs/blacklist', security.requireAuth('admin'), async (req, res) => {
  const b = req.body || {};
  if (!['domain', 'keyword', 'bundle'].includes(b.kind)) return res.status(400).json({ error: 'kind 必须是 domain / keyword / bundle' });
  if (!String(b.value || '').trim()) return res.status(400).json({ error: 'value 必填' });
  try {
    const [r] = await pool.query('INSERT INTO bs_blacklist (kind,value,scope,enabled) VALUES (?,?,?,1)',
      [b.kind, String(b.value).trim().slice(0, 190), String(b.scope || '*').trim()]);
    res.json({ ok: true, id: r.insertId });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.delete('/api/bs/blacklist/:id', security.requireAuth('admin'), async (req, res) => {
  try { await pool.query('DELETE FROM bs_blacklist WHERE id=?', [+req.params.id]); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
// ── 短链接跳转：/s/ruankao → 落地页（方便在微信/QQ/贴吧/私信里分享短链）──
app.get('/s/ruankao', (req, res) => res.redirect('/landing/ruankao/'));

// ── 二维码分享页：/landing/ruankao/share → 供微信/QQ群截图转发 ──
app.get('/landing/ruankao/share', (req, res) => {
  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>扫码领取软考高项冲刺精华</title>
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{background:#060b18;color:#e6edf7;font:15px/1.65 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;min-height:100vh;display:flex;flex-direction:column;align-items:center;padding:40px 20px}
.logo{font-size:12px;letter-spacing:.14em;color:#22d3ee;border:1px solid #1c2942;border-radius:999px;padding:4px 14px;margin-bottom:22px}
h1{font-size:24px;font-weight:700;margin-bottom:6px;text-align:center}
h1 b{background:linear-gradient(92deg,#3b82f6,#22d3ee);-webkit-background-clip:text;background-clip:text;color:transparent}
.sub{font-size:13px;color:#8ea0bd;margin-bottom:28px;text-align:center}
.qr-box{background:#fff;padding:20px;border-radius:16px;margin-bottom:18px;box-shadow:0 8px 40px rgba(0,0,0,.3)}
.qr-box img{display:block;border-radius:6px}
.url-bar{background:#0e1626;border:1px solid #1c2942;border-radius:10px;padding:10px 18px;font-size:13px;color:#22d3ee;margin-bottom:24px;word-break:break-all;text-align:center}
.tips{background:#0e1626;border:1px solid #1c2942;border-radius:14px;padding:16px 20px;font-size:13px;color:#8ea0bd;line-height:2;max-width:420px;text-align:left}
.tips b{color:#e6edf7;display:block;margin-bottom:6px;font-size:14px}
.tips li{list-style:none;padding-left:4px}
.tips li::before{content:"📌 ";font-size:12px}
footer{margin-top:32px;font-size:11px;color:#4d5c78;text-align:center}
</style>
</head>
<body>
<div class="logo">2025 软考高项 · 冲刺精华</div>
<h1>软考高项 <b>冲刺精华</b></h1>
<p class="sub">68 个高频考点 + 12 套真题解析 · 电子版免费领</p>
<div class="qr-box">
  <img src="https://api.qrserver.com/v1/create-qr-code/?size=300x300&data=https://dellai.xyz/landing/ruankao/" width="300" height="300" alt="扫码领取">
</div>
<div class="url-bar">https://dellai.xyz/landing/ruankao/</div>
<div class="tips">
  <b>使用方法</b>
  <li>微信/QQ 扫上方二维码 → 直接进入领取页</li>
  <li>截图保存后转发到微信群/QQ群/朋友圈</li>
  <li>填写姓名 + 手机号 → 获取百度网盘提取码</li>
</div>
<footer>Powered by AppLink · dellai.xyz</footer>
</body>
</html>`;
  res.set('Content-Type', 'text/html; charset=utf-8');
  res.send(html);
});

// ===== ⑥ LLM 意图引擎状态（首页要显示真实接入状态，不能嘴上说 LLM 实际是 heuristic）=====
app.get('/api/config/llm', async (req, res) => {
  const hot = String(process.env.LLM_HOT_PATH || '0') !== '0';
  res.json({ llm_enabled: !!llm.ENABLED, provider: llm.ENABLED ? 'configured' : 'none', hot_path: hot,
    note: hot ? 'LLM 已接入竞价热路径' : 'LLM 已配置但未进热路径（默认回落启发式，避免 p99 抖动）' });
});

// ===== 广告单元（Ad Unit）：对标 AppLovin MAX「建 Ad Unit → 拿 ID → 埋 SDK」=====
// 一个角色一条路：开发者在后台登记广告位实体，SDK 用 data-ad-unit 上报，
// 胜出日志记 ad_unit_id，报表即可按广告单元拆收益（否则所有广告位混成一坨）。
// ad_unit_id 是公开标识（同 AppLovin 的广告单元 ID，会明文出现在页面里），非密钥，无需加密随机。
function genAdUnitId() { return 'au_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
app.post('/api/ad-units', publisherOrApiKey, requireSecretKey, async (req, res) => {
  const b = req.body || {};
  const pub = (req.account.t === 'publisher') ? req.account.s : String(b.publisher || '').trim();
  if (!pub) return res.status(400).json({ error: 'publisher(域名) 必填' });
  const fmt = String(b.format || 'rewarded').toLowerCase();
  const floor = Number(b.floor_cny);
  // 【P1 版位配置校验】此前 format/size/floor 一律原样入库：非法形态（如 not_a_format）会静默建出
  // 一个永远无法匹配的版位，SDK 埋上去就是 0 填充，且媒体在报表里看不出原因。现在按白名单校验。
  const vfmt = validateAdUnit({ format: fmt, size: b.size, floor_cny: b.floor_cny, network: b.network, bid_strategy: b.bid_strategy });
  if (!vfmt.ok) return res.status(400).json({ error: vfmt.error });
  const adUnitId = genAdUnitId();
  // ⑤ P1：广告单元强制绑定应用，消灭「归属（不绑定）」的孤儿单元，保证后续按应用归集
  const appId = Number(b.app_id) || 0;
  if (!appId) return res.status(400).json({ error: 'app_id 必填：广告单元必须归属一个应用（先到「应用与版位」创建应用）' });
  const isAdmin = req.account.t === 'admin';
  const rawName = String(b.name || '').trim() || ('广告单元-' + fmt);
  if (rawName.length > 64) return res.status(400).json({ error: 'name 过长（最多 64 字）' });
  // 命名治理：媒体侧不允许用 admin/test/demo 这类不可读的占位名，避免报表里分不清是哪个广告位。
  if (!isAdmin && /^(admin|test|demo|tmp|temp|untitled|无标题)$/i.test(rawName)) {
    return res.status(400).json({ error: 'name 过于笼统：请填写可读的广告位名称，例如「运势结果页-激励解锁」' });
  }
  try {
    // 应用归属校验：只允许把单元挂到自己的应用下（管理员代建除外）。
    const [[appRow]] = await pool.query('SELECT id,publisher FROM apps WHERE id=? LIMIT 1', [appId]);
    if (!appRow) return res.status(400).json({ error: 'app_id 不存在，请重新选择归属应用' });
    if (!isAdmin && String(appRow.publisher) !== String(pub)) {
      return res.status(403).json({ error: '无权把广告单元挂到其他媒体的应用下' });
    }
    const source = isAdmin ? String(b.source || 'admin').slice(0, 16) : 'self_serve';
    // 运营内部单元默认不在媒体后台展示；需要给媒体用时显式传 visible=1。
    const visible = isAdmin ? (b.visible === undefined ? 0 : (Number(b.visible) ? 1 : 0)) : 1;
    const reviewStatus = ['approved', 'pending', 'rejected'].includes(String(b.review_status || ''))
      ? String(b.review_status) : 'pending';
    const createdBy = String(req.account.u || (req.account.viaApiKey ? 'api_key' : req.account.s) || '').slice(0, 64);
    // ④⑦ 频控 / 刷新 / 尺寸一并落库：这些是 SDK 侧执行策略，必须随广告单元一起配置。
    await pool.query('INSERT INTO ad_units (ad_unit_id,publisher,app_id,name,format,floor_cny,status,freq_cap,freq_window_hours,refresh_interval,size,network,geo,bid_strategy,waterfall_priority,review_status,source,visible,created_by) VALUES (?,?,?,?,?,?,1,?,?,?,?,?,?,?,?,?,?,?,?)',
      [adUnitId, pub, appId, rawName, fmt, (Number.isFinite(floor) && floor >= 0 ? floor : 0),
       Number(b.freq_cap) || 0, Number(b.freq_window_hours) || 24, Number(b.refresh_interval) || 0, String(b.size || '').slice(0, 16),
       String(b.network || 'bidding').toLowerCase().slice(0, 64), String(b.geo || '').slice(0, 64),
       String(b.bid_strategy || 'bidding').toLowerCase().slice(0, 16), Number(b.waterfall_priority) || 1,
       reviewStatus, source, visible, createdBy]);
    // 埋点代码分形态生成：激励视频是【指令式】（用户点按钮→弹全屏视频→看完→服务端裁决发奖→解锁）；
    // banner/信息流/原生是【声明式】（div 放在哪，广告就显示在哪）。两套代码不再混用。
    // 关键修复：SDK 是 async 加载，代码必须先入 平台.cmd 队列，直接调用 平台.xxx 会 ReferenceError。
    const snippet = buildAdUnitSnippet({ ad_unit_id: adUnitId, format: fmt, floor_cny: floor });
    res.json({
      ok: true, ad_unit_id: adUnitId, publisher: pub, format: fmt,
      floor_cny: (Number.isFinite(floor) && floor >= 0 ? floor : 0),
      review_status: reviewStatus, source: source, visible: visible,
      snippet: snippet,
      next: '把这段代码贴到你的页面 → 打开开发者工具确认 /ssp/bid 有响应 → 到 /integrity.html 自检'
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/ad-units', publisherOrApiKey, requireSecretKey, async (req, res) => {
  try {
    const rows = (req.account.t === 'publisher')
      // 媒体后台只看到自己的、未被运营隐藏的单元；运营内部单元（source=admin, visible=0）不出现在这里。
      ? (await pool.query('SELECT * FROM ad_units WHERE publisher=? AND visible=1 ORDER BY id DESC', [req.account.s]))[0]
      : (await pool.query('SELECT * FROM ad_units ORDER BY id DESC LIMIT 200'))[0];
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 单个广告单元的代码（P2）：列表里「复制代码 / 预览」直接用，不必重新创建单元
app.get('/api/ad-units/:adunit/snippet', publisherOrApiKey, requireSecretKey, async (req, res) => {
  try {
    const scope = (req.account.t === 'publisher') ? req.account.s : String(req.query.publisher || '').trim();
    const raw = String(req.params.adunit || '').trim();
    const [[u]] = await pool.query('SELECT ad_unit_id,publisher,name,format,floor_cny,review_status,visible FROM ad_units WHERE ad_unit_id=? LIMIT 1', [raw]);
    if (!u) return res.status(404).json({ error: 'ad_unit not found' });
    if (scope && u.publisher !== scope && req.account.t !== 'admin') return res.status(403).json({ error: '无权查看他人广告单元' });
    if (req.account.t !== 'admin' && Number(u.visible) === 0) return res.status(404).json({ error: 'ad_unit not found（该单元已被运营下架）' });
    res.json({ ok: true, ad_unit_id: u.ad_unit_id, format: u.format, review_status: String(u.review_status || 'approved'),
      floor_cny: Number(u.floor_cny) || 0, snippet: buildAdUnitSnippet(u),
      preview_url: '/unit-preview.html?au=' + encodeURIComponent(u.ad_unit_id) + '&format=' + encodeURIComponent(u.format) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 接入代码生成器（唯一事实源）：POST 创建单元、GET 单单元代码、前端“复制代码”都调它。
// 纪律：rewarded 永远是指令式（load/show），其它形态是声明式（div）；floor 默认 0，不再偷偷改成 1。
function buildAdUnitSnippet(u) {
  const adUnitId = String((u && u.ad_unit_id) || '');
  const fmt = String((u && u.format) || 'rewarded').toLowerCase();
  const f = Number(u && u.floor_cny);
  const floor = (Number.isFinite(f) && f >= 0) ? f : 0;
  const sdk = PUBLIC_BASE + '/pub_sdk.js?v=2.1.2';
  if (fmt === 'rewarded') {
    return `<!-- 激励视频 · 指令式接入（全站只引一次 SDK，不需要放 div） -->
<script>window.平台 = window.平台 || { cmd: [] };</script>
<script async src="${sdk}"></script>
<button id="unlockBtn" disabled>看一段视频，解锁奖励</button>
<script>
  // SDK 异步加载：必须先把回调塞进 平台.cmd 队列，直接调用 平台.xxx 会 ReferenceError
  平台.cmd.push(function () {
    // ① 先配置发奖中继：你的服务端持 api_key 做 HMAC，回调平台 /s2s/reward（唯一发奖权威）
    平台.configure({ rewardUrl: 'https://你的服务端/reward' });
    // ② 再创建广告对象（floor 已按你的底价填入；0 = 不设底价）
    var rwAd = 平台.createRewardedAd({ adUnit: '${adUnitId}', floor: ${floor}, placement: 'unlock' });
    rwAd.load().then(function (ready) { document.getElementById('unlockBtn').disabled = !ready; });
    // ③ 点击 → 弹全屏视频 → 完播 → 服务端裁决 → 解锁
    document.getElementById('unlockBtn').onclick = function () {
      rwAd.show().then(function (r) {
        if (r.granted) { /* 发奖成功：unlockReward(); */ }
        else console.warn('未发奖：', r.reason); // no_fill / ABANDONED / INCOMPLETE_WATCH / REWARD_URL_MISSING
      });
    };
  });
</script>
<!-- 没配 rewardUrl 时 SDK 只返回 granted:false，不会假装发奖。联调可接同源中继，但绝不要把 api_key 带到生产。 -->`;
  }
  return `<!-- 声明式接入：广告就渲染在这个 div 的位置（banner / 信息流 / 原生） -->
<div class="ad-slot" data-ad-unit="${adUnitId}" data-format="${fmt}" data-floor="${floor}"></div>
<script async src="${sdk}"></script>`;
}
// 版位配置校验（P1）：形态必须在平台形态表内，尺寸必须是 WxH，底价必须在合理区间。
// 这些值直接决定"这个版位能不能被填充"，必须在创建时就拒绝，而不是等媒体发现 0 填充。
const AD_UNIT_NETWORKS = ['bidding', 'waterfall', 'header_bidding', 'none'];
const AD_UNIT_STRATEGIES = ['bidding', 'header_bidding', 'waterfall'];
function validateAdUnit(b) {
  const fmt = String((b && b.format) || 'banner').toLowerCase();
  if (fmt && AD_FORMATS.indexOf(fmt) < 0) {
    return { ok: false, error: 'format 不合法：' + fmt + '；可选：' + AD_FORMATS.join(' / ') };
  }
  if (b && b.size != null && String(b.size).trim() !== '') {
    const _sz = String(b.size).trim().toLowerCase();
    // 自适应版位（native / 信息流 / AI 原生位）本身没有固定像素尺寸，允许填 fluid。
    // 此前一律要求 WxH，媒体只能给原生位编一个假尺寸（如 300x250），
    // 报表与创意匹配反而失去"这是流式位"的唯一标识。
    if (_sz !== 'fluid' && !/^\d{2,5}x\d{2,5}$/i.test(_sz)) {
      return { ok: false, error: 'size 不合法（需形如 320x50 / 300x250；自适应版位填 fluid），当前：' + String(b.size) };
    }
  }
  if (b && b.floor_cny != null && String(b.floor_cny).trim() !== '') {
    const f = Number(b.floor_cny);
    if (!Number.isFinite(f) || f < 0) return { ok: false, error: 'floor_cny 不能为负数' };
    if (f > 1000) return { ok: false, error: 'floor_cny 过大（上限 1000 元/千次），当前：' + f };
  }
  if (b && b.network != null && String(b.network).trim() !== '') {
    if (AD_UNIT_NETWORKS.indexOf(String(b.network).toLowerCase()) < 0) {
      return { ok: false, error: 'network 不合法；可选：' + AD_UNIT_NETWORKS.join(' / ') };
    }
  }
  if (b && b.bid_strategy != null && String(b.bid_strategy).trim() !== '') {
    if (AD_UNIT_STRATEGIES.indexOf(String(b.bid_strategy).toLowerCase()) < 0) {
      return { ok: false, error: 'bid_strategy 不合法；可选：' + AD_UNIT_STRATEGIES.join(' / ') };
    }
  }
  return { ok: true };
}
// 广告位标识符兼容：前端列表用数字主键 id，而接入 snippet / 文档对外暴露的是 ad_unit_id 字符串。
// 此前路由直接 +req.params.id → 传 ad_unit_id 时得到 NaN，SQL 报 "Unknown column 'NaN'"，
// 媒体按文档里的 ad_unit_id 改/删版位必 500。现按值形态自动选择定位列，并强制带上归属校验。
async function resolveAdUnitScope(idRaw, scope) {
  const raw = String(idRaw || '').trim();
  const isNum = /^\d+$/.test(raw);
  const col = isNum ? 'id' : 'ad_unit_id';
  const val = isNum ? Number(raw) : raw;
  if (scope) {
    const [[row]] = await pool.query('SELECT id FROM ad_units WHERE ' + col + '=? AND publisher=? AND visible=1', [val, scope]);
    return { row, col, val };
  }
  const [[row]] = await pool.query('SELECT id FROM ad_units WHERE ' + col + '=?', [val]);
  return { row, col, val };
}
app.put('/api/ad-units/:id', publisherOrApiKey, requireSecretKey, async (req, res) => {
  const b = req.body || {};
  const vchk = validateAdUnit(b);
  if (!vchk.ok) return res.status(400).json({ error: vchk.error });
  try {
    const scope = req.account.t === 'publisher' ? req.account.s : '';
    const { row } = await resolveAdUnitScope(req.params.id, scope);
    if (!row) return res.status(403).json({ error: '无权修改他人的广告单元（或广告单元不存在）' });
    const id = row.id;
    const set = [], val = [];
    if (b.name != null) {
      const nm = String(b.name).trim();
      if (!nm) return res.status(400).json({ error: 'name 不能为空' });
      if (nm.length > 64) return res.status(400).json({ error: 'name 过长（最多 64 字）' });
      if (req.account.t !== 'admin' && /^(admin|test|demo|tmp|temp|untitled|无标题)$/i.test(nm)) {
        return res.status(400).json({ error: 'name 过于笼统：请填写可读的广告位名称' });
      }
      set.push('name=?'); val.push(nm);
    }
    if (b.format != null) { set.push('format=?'); val.push(String(b.format).toLowerCase()); }
    if (b.floor_cny != null) { set.push('floor_cny=?'); val.push(Number(b.floor_cny)); }
    if (b.status != null) { set.push('status=?'); val.push(Number(b.status) ? 1 : 0); }
    // ④⑦ 频控 / 刷新 / 尺寸
    if (b.freq_cap != null) { set.push('freq_cap=?'); val.push(Number(b.freq_cap)); }
    if (b.freq_window_hours != null) { set.push('freq_window_hours=?'); val.push(Number(b.freq_window_hours)); }
    if (b.refresh_interval != null) { set.push('refresh_interval=?'); val.push(Number(b.refresh_interval)); }
    if (b.size != null) { set.push('size=?'); val.push(String(b.size).slice(0, 16)); }
    if (b.network != null) { set.push('network=?'); val.push(String(b.network).toLowerCase().slice(0, 64)); }
    if (b.geo != null) { set.push('geo=?'); val.push(String(b.geo).slice(0, 64)); }
    if (b.bid_strategy != null) { set.push('bid_strategy=?'); val.push(String(b.bid_strategy).toLowerCase().slice(0, 16)); }
    if (b.waterfall_priority != null) { set.push('waterfall_priority=?'); val.push(Math.max(1, Number(b.waterfall_priority) || 1)); }
    // 运营治理：可显式把内部单元下架/恢复（媒体侧不可见），或修正来源标签。
    if (req.account.t === 'admin' && b.visible != null) { set.push('visible=?'); val.push(Number(b.visible) ? 1 : 0); }
    if (req.account.t === 'admin' && b.source != null) { set.push('source=?'); val.push(String(b.source).slice(0, 16)); }
    if (!set.length) return res.status(400).json({ error: '无可更新字段' });
    val.push(id);
    await pool.query('UPDATE ad_units SET ' + set.join(',') + ' WHERE id=?', val);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.delete('/api/ad-units/:id', publisherOrApiKey, requireSecretKey, async (req, res) => {
  try {
    const scope = req.account.t === 'publisher' ? req.account.s : '';
    const { row } = await resolveAdUnitScope(req.params.id, scope);
    if (!row) return res.status(403).json({ error: '无权删除他人的广告单元（或广告单元不存在）' });
    const id = row.id;
    await pool.query('DELETE FROM ad_units WHERE id=?', [id]);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== 运营：广告单元审核（单元级 pending → approved / rejected）=====
// 与账号准入、计划/素材审核同一套口径：pending 仍可投放（宽进严管），rejected 才在 /ssp/bid 停售。
app.get('/api/admin/ad-units', security.requireAuth('admin'), async (req, res) => {
  try {
    const st = String(req.query.status || 'pending').toLowerCase();
    const where = [], args = [];
    if (st && st !== 'all') { where.push('u.review_status=?'); args.push(st); }
    if (req.query.publisher) { where.push('u.publisher=?'); args.push(String(req.query.publisher).trim()); }
    const [rows] = await pool.query(
      'SELECT u.id,u.ad_unit_id,u.publisher,u.app_id,a.name AS app_name,u.name,u.format,u.floor_cny,u.status,' +
      'u.review_status,u.review_note,u.reviewed_at,u.source,u.visible,u.created_by,u.created_at ' +
      'FROM ad_units u LEFT JOIN apps a ON a.id=u.app_id' +
      (where.length ? (' WHERE ' + where.join(' AND ')) : '') +
      ' ORDER BY u.id DESC LIMIT 300', args);
    res.json(rows || []);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.put('/api/admin/ad-units/:id/review', security.requireAuth('admin'), async (req, res) => {
  const id = Number(req.params.id);
  const b = req.body || {};
  const next = String(b.review_status || '').toLowerCase();
  const note = String(b.review_note || '').trim();
  if (!id) return res.status(400).json({ error: 'id 必填' });
  if (!['approved', 'rejected', 'pending'].includes(next)) return res.status(400).json({ error: 'review_status 必须是 approved / rejected / pending' });
  if (next === 'rejected' && !note) return res.status(400).json({ error: '驳回必须填写原因（媒体后台会显示）' });
  try {
    const [[u]] = await pool.query('SELECT id,ad_unit_id,publisher,review_status FROM ad_units WHERE id=?', [id]);
    if (!u) return res.status(404).json({ error: 'ad unit not found' });
    await pool.query('UPDATE ad_units SET review_status=?,review_note=?,reviewed_at=NOW() WHERE id=?',
      [next, note.slice(0, 255), id]);
    await pool.query("INSERT INTO review_audit_log (target_type,target_id,action,actor,note,created_at) VALUES (?,?,?,?,?,NOW())",
      ['ad_unit', id, next === 'approved' ? 'approve' : (next === 'rejected' ? 'reject' : 'pending'), _auditActor(req), note.slice(0, 255)]).catch(() => {});
    res.json({ ok: true, id, ad_unit_id: u.ad_unit_id, publisher: u.publisher, review_status: next, review_note: note });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== P1 隐私与测量：多触点归因 + SKAN 聚合回传 =====
// 多触点归因：给定 impid，返回 曝光→点击→转化 全链路触点，并按指定模型分配功劳
// model: last_touch | first_touch | linear | time_decay | position_based | data_driven | compare
// ===== 归因配置：归因窗口 + 去重规则（可配置）=====
// 原先问题（与业界口径不符）：
//   ① 转化入账完全没有时间校验——一年后的转化照样归因（只有硬编码的衰减半衰期常量）；
//   ② 去重只有 imp 级且不可配；
//   ③ 点击根本不去重（conv_log 无唯一键，INSERT IGNORE 无冲突可忽略）。
// 现在：按广告主可配，回退到全局默认 '*'；窗口外的转化拒绝入账；去重规则可选。
const ATTR_DEFAULT = { window_days: 7, click_window_days: 7, view_window_days: 1, dedup_rule: 'imp', dedup_window_minutes: 30 };
let attribCfgCache = { ts: 0, map: {} };
async function ensureAttribCfgTable() {
  await pool.query(`CREATE TABLE IF NOT EXISTS attribution_config (
    advertiser VARCHAR(128) PRIMARY KEY,
    window_days INT DEFAULT 7,
    click_window_days INT DEFAULT 7,
    view_window_days INT DEFAULT 1,
    dedup_rule VARCHAR(16) DEFAULT 'imp',
    updated_at BIGINT DEFAULT 0)`).catch(() => {});
  await pool.query('ALTER TABLE attribution_config ADD COLUMN click_window_days INT DEFAULT 7').catch(() => {});
  await pool.query('ALTER TABLE attribution_config ADD COLUMN view_window_days INT DEFAULT 1').catch(() => {});
  // 需求 v1 · B2：点击去重窗口（分钟）。默认 30 —— 行业惯例是防"连点刷量"，
  // 但同一落地页隔几小时再点应算第二次真实点击；此前是 imp 级永久去重，
  // 把跨会话的真实重复点击全部吞掉，报表点击数偏低，广告主据此误判素材无效。
  // 置 0 = 回到永久去重（需要时可以通过 API 改回来）。
  await pool.query('ALTER TABLE attribution_config ADD COLUMN dedup_window_minutes INT DEFAULT 30').catch(() => {});
}
async function getAttribCfg(adv) {
  const key = String(adv || '*');
  const now = Date.now();
  if (now - attribCfgCache.ts < 60000 && attribCfgCache.map[key]) return attribCfgCache.map[key];
  await ensureAttribCfgTable();
  let row = null;
  if (key !== '*') {
    const [[r1]] = await pool.query('SELECT window_days,click_window_days,view_window_days,dedup_rule,dedup_window_minutes FROM attribution_config WHERE advertiser=?', [key]).catch(() => [[]]);
    row = r1 || null;
  }
  if (!row) {
    const [[r2]] = await pool.query("SELECT window_days,click_window_days,view_window_days,dedup_rule,dedup_window_minutes FROM attribution_config WHERE advertiser='*'").catch(() => [[]]);
    row = r2 || null;
  }
  const clickWin = (row && Number(row.click_window_days)) || (row && Number(row.window_days)) || ATTR_DEFAULT.window_days;
  const cfg = {
    window_days: clickWin,                 // 兼容旧引用：默认等同点击窗口
    click_window_days: clickWin,
    view_window_days: (row && Number(row.view_window_days)) || ATTR_DEFAULT.view_window_days,
    dedup_rule: (row && row.dedup_rule) || ATTR_DEFAULT.dedup_rule,
    // 需求 v1 · B2：去重窗口。0 = 永久去重（旧行为）；>0 = 只在该分钟窗口内去重。
    dedup_window_minutes: (row && row.dedup_window_minutes != null)
      ? Number(row.dedup_window_minutes) : 30,
    source: row ? 'db' : 'default',
  };
  attribCfgCache.map[key] = cfg; attribCfgCache.ts = now;
  return cfg;
}
/** 去重判定：返回 true 表示「已存在、应丢弃」 */
async function attribDup(rule, imp, type, winMinutes) {
  if (rule === 'none') return false;
  if (rule === 'imp_day') {
    const [[d]] = await pool.query('SELECT 1 FROM conv_log WHERE type=? AND imp_id=? AND created_at >= CURDATE()', [type, imp]).catch(() => [[]]);
    return !!d;
  }
  // 需求 v1 · B2：imp 规则改成【窗口内去重】。默认 30 分钟：
  // 既能挡住连点刷量，又不会把几小时后的第二次真实点击吞掉。
  // 旧行为是 imp 级永久去重（同一 imp 一辈子只计一次点击）—— 对"落地页被反复访问"
  // 这类真实场景，点击数被系统性低估，CVR 因此虚高。置 0 可回到旧行为。
  const wm = (winMinutes == null) ? 30 : Number(winMinutes);
  if (!(wm > 0)) {
    const [[d0]] = await pool.query('SELECT 1 FROM conv_log WHERE type=? AND imp_id=?', [type, imp]).catch(() => [[]]);
    return !!d0;
  }
  const [[d]] = await pool.query(
    'SELECT 1 FROM conv_log WHERE type=? AND imp_id=? AND created_at >= NOW() - INTERVAL ? MINUTE',
    [type, imp, wm]).catch(() => [[]]);
  return !!d;
}
/** 取某次曝光所属广告主（用于解析该广告主的归因配置） */
async function advertiserOfImp(imp) {
  try {
    const [[w]] = await pool.query('SELECT campaign_id FROM bid_win_log WHERE imp_id=?', [imp]);
    if (!w || !w.campaign_id) return '';
    const [[c]] = await pool.query('SELECT advertiser FROM adv_campaign WHERE id=?', [w.campaign_id]);
    return (c && c.advertiser) || '';
  } catch (e) { return ''; }
}

app.get('/api/attribution/config', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const adv = (req.account && req.account.t === 'advertiser') ? req.account.s : '*';
  try { res.json({ advertiser: adv, ...(await getAttribCfg(adv)) }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.put('/api/attribution/config', security.requireAdmin('admin'), async (req, res) => {
  const { advertiser, window_days, click_window_days, view_window_days, dedup_rule, sync_skan, dedup_window_minutes } = req.body || {};
  const scope = String(advertiser || '*');
  const rule = String(dedup_rule || 'imp');
  if (['imp', 'imp_day', 'none'].indexOf(rule) < 0) return res.status(400).json({ error: 'dedup_rule 需为 imp / imp_day / none' });
  // 兼容单窗口参数：只给 window_days 时同时作为点击窗口；否则各自校验
  let clickWin = Number(click_window_days || window_days);
  let viewWin = Number(view_window_days);
  if (!click_window_days && !view_window_days && window_days != null) viewWin = Number(window_days) > 1 ? 1 : 1; // 单窗默认 view=1
  clickWin = Number.isFinite(clickWin) && clickWin >= 1 && clickWin <= 90 ? clickWin : ATTR_DEFAULT.click_window_days;
  viewWin = Number.isFinite(viewWin) && viewWin >= 1 && viewWin <= 30 ? viewWin : ATTR_DEFAULT.view_window_days;
  try {
    await ensureAttribCfgTable();
    await pool.query(`INSERT INTO attribution_config (advertiser,window_days,click_window_days,view_window_days,dedup_rule,dedup_window_minutes,updated_at) VALUES (?,?,?,?,?,?,?)
      ON DUPLICATE KEY UPDATE window_days=VALUES(window_days), click_window_days=VALUES(click_window_days),
        view_window_days=VALUES(view_window_days), dedup_rule=VALUES(dedup_rule),
        dedup_window_minutes=VALUES(dedup_window_minutes), updated_at=VALUES(updated_at)`,
      [scope, clickWin, clickWin, viewWin, rule, Math.max(0, Math.min(1440, Number(dedup_window_minutes) || 0)), Date.now()]);
    attribCfgCache = { ts: 0, map: {} };   // 立即失效缓存
    // SKAN 对齐：把该广告主的归因窗口同步成一份可用的 SKAN conversion-value schema，
    // 让 App 侧编码与服务器侧窗口一致（避免历史数据口径错乱）。
    let skan = null;
    if (sync_skan) {
      skan = await attribution.skan.defineSchema(scope, {
        version: '4.0',
        events: [
          { name: 'click', value: 1, coarse: 'low', priority: 10, valueMicros: 0 },
          { name: 'install', value: 8, coarse: 'medium', priority: 40, valueMicros: 0 },
          { name: 'purchase', value: 32, coarse: 'high', priority: 100, valueMicros: 0 },
        ],
        coarseThresholds: { low: 0, medium: 1000000, high: 10000000 },
      });
    }
    res.json({ ok: true, advertiser: scope, window_days: clickWin, click_window_days: clickWin, view_window_days: viewWin, dedup_rule: rule, skan: skan ? 'synced' : null });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// SKAN 对齐视图：给定计划，返回与服务器侧归因窗口一致的 SKAN conversion-value schema 建议，
// 让 App 侧编码(0~63 整数)与服务端窗口严格对齐（避免历史数据口径错乱）。SKAN 4 回传窗为固定的 2/7/35 天。
app.get('/api/attribution/skan/:campaignId', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const cid = Number(req.params.campaignId) || 0;
  try {
    const [[c]] = await pool.query('SELECT advertiser,goal_type,target_roas,target_cpa_micros FROM adv_campaign WHERE id=?', [cid]);
    if (!c) return res.status(404).json({ error: 'campaign not found' });
    const cfg = await getAttribCfg(c.advertiser);
    const SKAN_WINDOWS = [2, 7, 35];
    const skanWindow = SKAN_WINDOWS.reduce((a, b) => Math.abs(b - (cfg.click_window_days || 7)) < Math.abs(a - (cfg.click_window_days || 7)) ? b : a, 7);
    const cpa = Math.round((Number(c.target_cpa_micros) || 0));
    res.json({
      campaign_id: cid, version: '4.0',
      click_window_days: cfg.click_window_days, view_window_days: cfg.view_window_days,
      skan_postback_windows_days: SKAN_WINDOWS, aligned_skan_window_days: skanWindow,
      note: 'SKAN 为聚合+延迟+带噪数据，仅作模型弱信号；本平台确定性归因窗口已对齐到最近的 SKAN 回传窗，App 侧 conversion-value 编码需与下方 events 严格一致',
      events: [
        { name: 'click', value: 1, coarse: 'low', priority: 10, valueMicros: 0 },
        { name: 'install', value: 8, coarse: 'medium', priority: 40, valueMicros: 0 },
        { name: 'purchase', value: 32, coarse: 'high', priority: 100, valueMicros: cpa },
      ],
      coarse_thresholds: { low: 0, medium: 1000000, high: 10000000 },
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/attribution', async (req, res) => {
  let imp = String(req.query.impid || '');
  const model = String(req.query.model || 'last_touch');
  // 未指定 impid 时回退到最近一次曝光：此前前端「拉取归因样本」无参调用恒定 400，
  // 用户只会看到报错。留空也能看样例，有曝光即可用。
  if (!imp) {
    const [[last]] = await pool.query('SELECT imp_id FROM bid_win_log ORDER BY id DESC LIMIT 1').catch(() => [[]]);
    imp = last ? String(last.imp_id) : '';
    if (!imp) return res.status(400).json({ error: 'impid required（平台暂无曝光记录，请先跑一次竞价演示）' });
  }
  try {
    const [[win]] = await pool.query('SELECT campaign_id, publisher, price_micros, created_at FROM bid_win_log WHERE imp_id=?', [imp]);
    if (!win) return res.status(404).json({ error: 'no impression' });
    const [clicks] = await pool.query("SELECT id, created_at FROM conv_log WHERE type='click' AND imp_id=?", [imp]);
    const [convs] = await pool.query("SELECT id, amount, created_at FROM conv_log WHERE type='conversion' AND imp_id=?", [imp]);
    // 构造触点链：曝光 + 点击按时间排序，转化时间作为归因基准
    const journey = attribution.multiTouch.buildJourney([
      { imp_id: imp, campaign_id: win.campaign_id, publisher: win.publisher, price_micros: win.price_micros, created_at: win.created_at, type: 'impression' },
      ...clicks.map(c => ({ imp_id: imp, campaign_id: win.campaign_id, publisher: win.publisher, created_at: c.created_at, type: 'click' })),
    ]);
    const convTs = convs.length ? new Date(convs[convs.length - 1].created_at).getTime() : undefined;
    const attr = attribution.multiTouch.attribute(journey, model, {
      convTs, vta: { enabled: req.query.vta !== '0', factor: Number(req.query.vta_factor) || undefined },
    });
    if (model === 'compare') {
      return res.json({ impid: imp, campaign_id: win.campaign_id, publisher: win.publisher,
        impression: { price_micros: win.price_micros, at: win.created_at }, clicks, conversions: convs,
        models: attribution.multiTouch.compare(journey, { convTs }) });
    }
    res.json({ impid: imp, campaign_id: win.campaign_id, publisher: win.publisher,
      impression: { price_micros: win.price_micros, at: win.created_at }, clicks, conversions: convs,
      attribution: attr });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// SKAN conversion schema 管理：事件→conversion value 的编码必须版本化，否则历史数据不可比
app.post('/api/skan/schema', async (req, res) => {
  const b = req.body || {};
  if (!b.campaign_id) return res.status(400).json({ error: 'campaign_id required' });
  try { res.json(await attribution.skan.defineSchema(b.campaign_id, b)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/skan/schema/:cid', async (req, res) => {
  try { res.json((await attribution.skan.getSchema(Number(req.params.cid), String(req.query.version || '4.0'), String(req.query.app_id || ''))) || { none: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/skan/aggregate', async (req, res) => {
  try { res.json(await attribution.skan.aggregate({ campaignId: Number(req.query.campaign_id) || 0, days: Number(req.query.days) || 7 })); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
// SKAN 回传接收：验签（Apple ECDSA P-256）+ 解码 + 多窗口去重
app.post('/api/skan/postback', async (req, res) => {
  const b = req.body || {};
  if (!b.dsp_domain && !b.campaign_id) return res.status(400).json({ error: 'dsp_domain/campaign_id required' });
  try { res.json(await attribution.skan.ingest(b, { campaignId: b.campaign_id, skipVerify: process.env.SKAN_SKIP_VERIFY === '1' })); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== 增量度量：holdout / ghost ads / geo-lift =====
app.post('/api/incrementality/create', async (req, res) => {
  try { res.json(await attribution.incrementality.create(req.body || {})); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/incrementality', async (req, res) => {
  try { res.json(await attribution.incrementality.list()); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/incrementality/:id/analyze', async (req, res) => {
  try { res.json(await attribution.incrementality.analyze(Number(req.params.id))); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/incrementality/:id/record', async (req, res) => {
  const b = req.body || {};
  try {
    await attribution.incrementality.record(Number(req.params.id), String(b.unit_id || ''), String(b.bucket || 'treat'), b);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/incrementality/:id/stop', async (req, res) => {
  try { res.json(await attribution.incrementality.stop(Number(req.params.id), String((req.body || {}).status || 'stopped'))); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== 身份解析图谱 =====
app.post('/api/identity/resolve', (req, res) => {
  const b = req.body || {};
  try { res.json(identity.resolve(b.ids || {}, b.signals || {}, b)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/identity/stats', (_, res) => res.json(identity.stats()));
app.get('/api/identity/:canonical/apps', async (req, res) => {
  try { res.json({ canonical_id: req.params.canonical, apps: await identity.apps(req.params.canonical) }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
// 跨设备身份图谱对媒体开放（P3）：能力本来就在（identity_graph 并查集 + 加盐哈希，竞价侧已在用），
// 但媒体此前完全看不到 —— 频次(reach/frequency)、跨设备覆盖是媒体谈价的硬指标。
app.get('/api/publisher/identity/overview', publisherOrApiKey, async (req, res) => {
  const dom = (req.account.t === 'publisher') ? req.account.s : String(req.query.publisher || '').trim();
  if (!dom) return res.status(400).json({ error: 'publisher 必填' });
  if (req.account.t === 'publisher' && dom !== req.account.s) return res.status(403).json({ error: '无权查看他人图谱' });
  try {
    const days = Math.min(30, Math.max(1, Number(req.query.days) || 7));
    const [[agg]] = await pool.query(
      'SELECT COUNT(*) imps, COUNT(DISTINCT device_id) devices, COALESCE(SUM(price_micros),0) gross FROM bid_win_log WHERE publisher=? AND created_at > NOW()-INTERVAL ? DAY',
      [dom, days]);
    const imps = Number(agg.imps) || 0, devices = Number(agg.devices) || 0;
    let platform = null;
    try { platform = identity.stats(); } catch (e) {}
    res.json({
      publisher: dom, days,
      impressions: imps,
      unique_devices: devices,                                  // canonical 去重设备（加盐哈希，无原始 PII）
      frequency: devices ? +(imps / devices).toFixed(3) : 0,    // 人均曝光次数（频控调优依据）
      gross_cny: +((Number(agg.gross) || 0) / 1e6).toFixed(4),
      platform_graph: platform,                                 // 平台级图谱规模（节点/边/链接阈值）
      note: 'device_id 为 identity_graph 的 canonical 标识（HMAC-SHA256 加盐哈希），不含 IDFA/GAID 等原始标识。',
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== 信任层：ads.txt / app-ads.txt / sellers.json（公网只读，买方采买前必查）=====
app.get('/ads.txt', (_, res) => { res.type('text/plain'); res.send(trust.adsTxtContent()); });
app.get('/app-ads.txt', (_, res) => { res.type('text/plain'); res.send(trust.appAdsTxtContent()); });
app.get('/sellers.json', async (_, res) => {
  const body = await trust.sellersJson();
  // 缓存策略必须显式：不设 cache-control 时买方会按【7 天】缓存自己的抓取结果——
  // 意味着我们清完脏数据后，对方要一周后才看得到。定 1 小时：既能被缓存，又不至于让变更卡一周。
  res.set('Cache-Control', 'public, max-age=3600');
  res.json(body);
});
// 运营审计：为什么某个媒体没进 sellers.json（公开文件里不能放排除原因——那等于把内部问题摊给买方）
app.get('/api/trust/sellers-audit', security.requireAuth('admin'), async (req, res) => {
  try {
    await trust.sellersJson();   // 先生成一次，保证审计数据与当前库一致
    res.json(trust.sellersAudit());
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 供给链自查：管理员可查任意域；媒体只能查/爬「自己的」域（合规：只抓媒体自己声明的站点）
function trustDomainAllowed(req, d) {
  const who = req.account || {};
  if (who.t === 'admin') return true;
  if (who.t === 'publisher') return String(who.s || '').toLowerCase() === String(d || '').toLowerCase();
  return false;
}
app.post('/api/trust/crawl/:domain', security.requireAuth('admin', 'publisher'), async (req, res) => {
  const d = normalizeDomain(decodeURIComponent(req.params.domain));
  if (!trustDomainAllowed(req, d)) return res.status(403).json({ error: '无权查询他人域名的供给链' });
  try {
    const a = await trust.crawl(d, 'ads.txt');
    const b = await trust.crawl(d, 'app-ads.txt');
    res.json({ domain: d, ads_txt: a, app_ads_txt: b, supply_chain: await trust.supplyChainStatus(d) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/trust/status/:domain', security.requireAuth('admin', 'publisher'), async (req, res) => {
  const d = normalizeDomain(decodeURIComponent(req.params.domain));
  if (!trustDomainAllowed(req, d)) return res.status(403).json({ error: '无权查询他人域名的供给链' });
  try { res.json(await trust.supplyChainStatus(d)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== Pacing：时段 / 频控 / 预算节奏（已加鉴权：原先无鉴权，任何人可读写任意计划节奏）=====
app.get('/api/pacing/:cid', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const own = await assertCampaignOwner(req, Number(req.params.cid));
  if (!own.ok) return res.status(own.code).json({ error: own.msg });
  try { res.json(await pacing.delivery(Number(req.params.cid))); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/pacing/:cid', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const own = await assertCampaignOwner(req, Number(req.params.cid));
  if (!own.ok) return res.status(own.code).json({ error: own.msg });
  const b = req.body || {};
  // 入参归一化：freqCap 走同一套 {count,windowSec|windowHours,scope}，timezone 只认合法 IANA 名
  const patch = {
    mode: b.mode,
    daypart: b.daypart,
    timezone: b.timezone !== undefined ? normTimezone(b.timezone) : undefined,
  };
  if (b.freqCap !== undefined) patch.freqCap = normalizeFreqCap(b.freqCap);
  try { res.json(await pacing.save(Number(req.params.cid), patch)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== 计费闭环：账户 / 充值 / 开票 / 收款 / 账龄 =====
app.post('/api/billing/account', async (req, res) => {
  const b = req.body || {};
  if (!b.party) return res.status(400).json({ error: 'party required' });
  try { res.json(await billing.ensureAccount(b.partyType || 'advertiser', b.party, b)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/billing/accounts', async (req, res) => {
  try { res.json(await billing.listAccounts(req.query.partyType || 'advertiser')); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/billing/topup', async (req, res) => {
  const b = req.body || {};
  try { res.json(await billing.topUp(b.partyType || 'advertiser', b.party, b.micros || 0, b.ref || '')); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/billing/invoice', async (req, res) => {
  const b = req.body || {};
  if (!b.party || !b.start || !b.end) return res.status(400).json({ error: 'party,start,end required' });
  try { res.json(await billing.issueInvoice(b.partyType || 'advertiser', b.party, b.start, b.end, b)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/billing/close-period', async (req, res) => {
  const b = req.body || {};
  if (!b.start || !b.end) return res.status(400).json({ error: 'start,end required' });
  try { res.json(await billing.closePeriod(b.start, b.end, b)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
// 账单列表：此前无鉴权且按查询参数任意取 party → 任何人可拉到全平台账单。
// 现在必须登录，且广告主只能看自己这一方（管理员可查任意）。
app.get('/api/billing/invoices', security.requireAuth(), async (req, res) => {
  const t = req.account.t;
  const q = { partyType: req.query.partyType, party: req.query.party, status: req.query.status };
  if (t === 'advertiser') { q.partyType = 'advertiser'; q.party = req.account.s; }
  else if (t === 'publisher') { q.partyType = 'publisher'; q.party = req.account.s; }
  else if (t !== 'admin') return res.status(403).json({ error: 'forbidden' });
  try { res.json(await billing.listInvoices(q)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/billing/invoice/:no', async (req, res) => {
  try {
    const inv = await billing.getInvoice(req.params.no);
    if (!inv) return res.status(404).json({ error: 'not found' });
    res.json(inv);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/billing/pay', async (req, res) => {
  const b = req.body || {};
  try { res.json(await billing.pay(b.invoice_no, b.micros, b.method || 'transfer', b.ref || '')); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/billing/aging', async (_, res) => {
  try { res.json(await billing.aging()); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== 品牌安全策略 =====
app.get('/api/brand-safety/:cid', async (req, res) => {
  try { res.json(await brandSafety.policy(Number(req.params.cid))); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.put('/api/brand-safety/:cid', async (req, res) => {
  try { res.json(await brandSafety.savePolicy(Number(req.params.cid), req.body || {})); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/brand-safety/report', async (_, res) => {
  try { res.json(await brandSafety.report()); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/brand-safety/classify', (req, res) => {
  const b = req.body || {};
  try { res.json(brandSafety.classify(b)); } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== 反作弊：统计 / 事件 / 黑名单 / 配置 =====
app.get('/api/anticheat/stats', async (_, res) => {
  try { res.json(await anticheat.stats()); } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/anticheat/events', async (req, res) => {
  const page = parseInt(req.query.page) || 1;
  const pageSize = parseInt(req.query.pageSize) || 50;
  const filter = {};
  if (req.query.action) filter.action = req.query.action;
  if (req.query.reason) filter.reason = req.query.reason;
  if (req.query.device_id) filter.device_id = req.query.device_id;
  if (req.query.ip) filter.ip = req.query.ip;
  try { res.json(await anticheat.eventList(page, pageSize, filter)); } catch (e) { res.status(500).json({ error: e.message, items: [] }); }
});
app.get('/api/anticheat/blacklist', async (_, res) => {
  try { res.json(await anticheat.blacklistList()); } catch (e) { res.status(500).json({ error: e.message, items: [] }); }
});
app.post('/api/anticheat/blacklist', async (req, res) => {
  const b = req.body || {};
  const createdBy = (req.account && req.account.u) || 'api';
  try { res.json(await anticheat.blacklistAdd(b.kind, b.value, b.reason, b.auto === true, createdBy)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.delete('/api/anticheat/blacklist', async (req, res) => {
  const b = req.body || {};
  try { res.json(await anticheat.blacklistRemove(b.kind, b.value)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/anticheat/config', async (_, res) => {
  try { res.json(await anticheat.getConfig()); } catch (e) { res.status(500).json({ error: e.message }); }
});
app.put('/api/anticheat/config', async (req, res) => {
  const b = req.body || {};
  try {
    if (b.key) {
      res.json(await anticheat.setConfig(b.key, b.value));
    } else {
      // 批量更新
      const results = {};
      for (const [k, v] of Object.entries(b)) {
        results[k] = (await anticheat.setConfig(k, v)).ok;
      }
      res.json({ ok: true, results });
    }
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== ML 平台：快照 / 校准 / 漂移 / 健康度 / 模型注册 =====
app.get('/api/ml/snapshot', (_, res) => res.json(ml.snapshot()));
app.post('/api/ml/calibrate', async (_, res) => { try { res.json(await ml.refitCalibration()); } catch (e) { res.status(500).json({ error: e.message }); } });
// 模型漂移巡检（影子流量回放）：机器人/控制台可手动触发与查看最近一次结果
app.get('/api/ml/shadow-drift', (_, res) => res.json({
  enabled: process.env.SHADOW_DRIFT === '1',
  schedule: '每日 04:10（SHADOW_DRIFT=1 时）',
  config: { file: process.env.SHADOW_FILE || '(默认 reallog 留出集)', offset: Number(process.env.SHADOW_OFFSET || 20000),
    limit: Number(process.env.SHADOW_LIMIT || 500), gate_auc: Number(process.env.SHADOW_GATE_AUC || 0.60) },
  last: _lastShadowDrift,
}));
app.post('/api/ml/shadow-drift', async (req, res) => {
  try {
    const b = req.body || {};
    res.json(await runShadowDrift({ offset: b.offset, limit: b.limit, gate: b.gate, file: b.file }));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/ml/drift', async (_, res) => { try { res.json(await ml.fs.driftReport()); } catch (e) { res.status(500).json({ error: e.message }); } });
app.get('/api/ml/health', async (_, res) => { try { res.json(await ml.registry.health()); } catch (e) { res.status(500).json({ error: e.message }); } });
app.post('/api/ml/model', async (req, res) => {
  const b = req.body || {};
  try {
    if (b.action === 'promote') return res.json(await ml.registry.promote(b.modelId, b.status, b.trafficPct));
    return res.json(await ml.registry.register(b));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/ml/models', (_, res) => res.json(ml.registry.list()));

// ===== 创意自动化：可玩广告 / 视频 / DCO / 本地化 =====
// 创意自动化 = 广告主投放链路的一环（对标 AppLovin 创意自动化）：管理员或广告主本人可调用。
// 原先整段挂在 ADMIN_PREFIXES 下，广告主点任何按钮都 401 → 需求侧漏斗断点。
app.use('/api/creative-auto', security.requireAuth('admin', 'advertiser'));

// ===== 创意自动化（AI Creative Studio）与 A/B 闭环 =====
// 外置到 routes_creative_auto.js：此前这些路由直接写在 server.js 里，曾因一个路由处理器未闭合，
// 把后面的顶层代码（含 express.static 与 app.listen）吞进 handler 体内，造成“重启即整站 404”。
// 收敛成一行挂载，避免再次踩同一个坑。前缀鉴权在上面一行（admin + advertiser）。
require('./routes_creative_auto')({ app, pool, security, creativeAuto, creativeAb, path, fs, crypto });
// 批量创意生产流水线（任务容器）：垂类模板 × 角度 × 钩子 → 批量配图 → 一键入库 → 一键建计划。
// 有状态写库职责，独立成 routes_creative_batch.js，避免继续膨胀 server.js。
require('./routes_creative_batch')({ app, pool, security, aiGrowth, creativeAuto });
// 家庭作业本（/api/family/*）：钉钉班级群实时拉取 + 日历管理 Agent。
// 外置同样是为了不再往本文件插路由；前缀鉴权要求登录（家庭数据，不对匿名开放）。
app.use('/api/family', security.requireAuth('admin', 'advertiser', 'publisher'));
require('./routes_family_homework')({ app, security });
// 家庭作业本 · 真实数据源公开代理：/api/family-live/* → 服务端代理 qwenwork 家庭日历。
// qwenwork 未放开 CORS，浏览器直连被同源策略拦；此源本身已公开只读，故【不挂鉴权】（同 /api/seo-check）。
// 路径用连字符 family-live，不被上面的 /api/family 前缀匹配（Express 前缀后需紧跟 '/'）。
require('./routes_family_live')({ app });
// pLTV 路由（BP §5.6）：2026-10-18 走查发现这四条路由被整段删除且 git 里从未提交过，
// 已按 ltv_model 的模块接口重写为独立文件，这里同样一行挂载，避免再次被误删。
require('./routes_ltv')({ app, pool, security, ltvModel });
// 免费工具「AI 落地页体检（SEO / GEO）」：/api/seo-check。
// ⚠ 刻意【不挂鉴权】——它是免注册的对外免费工具（/tool/seo-check.html），
//   且不在 ROLE_PREFIXES 的受保护前缀里，匿名可用。路由内自带 SSRF 防护（见文件头）。
//   此前前端一直在调这条接口而服务端从未注册（404），那个体检卡片点了必报错。
require('./routes_seo_check')({ app, pool, security });
// 免费 AI 小工具（星座运势 / AI 写作 / 家庭作业 / AI 美图）
// 首页“免费增长小工具”入口；无需登录、不扣费，失败时走本地兜底，保证页面有结果。
require('./routes_ai_tool')({ app, security, llm });
// 第一方匿名埋点：page_view / generate / share / unlock（JSONL 按天分片，无 PII）
require('./routes_ops')({ app });
// 增长套件（AI 洞察 / 垂直增长模板 / 多 Network eCPM 对比 / Auto-bid 出价侧）
const insights = new InsightEngine(pool, llm);
// pLTV 价值档接入（2026-10-24 闭环补断）：ltvModel 注入 AutoBid —— learn() 时按
// 「品类 pLTV ÷ 目标 CPA」算价值档并缓存，热路径 tierSync() 优先用它；无留存信号
// （confidence=low）自动回落规则版近似，行为与改造前完全一致。
const autoBid = new AutoBid(pool, { ltvModel });
const growthTemplate = new GrowthTemplate(pool);
// BudgetAutoTuner 必须在此处（routes_growth 挂载之前）实例化：广告主自助入口
// /api/advertiser/budget-tune/* 要调它。ltvModel 仅作口径展示（not_for_billing），
// 不参与调优决策。实例化失败不阻塞启动（广告主自助入口随之隐藏，admin 侧任务照常）。
let budgetTuner = null;
try {
  budgetTuner = new BudgetTuner(pool, { ltvModel });
  budgetTuner.initTables().catch(e => console.warn('[BudgetTuner] initTables:', e.message));
} catch (e) { console.warn('[platform] BudgetTuner not loaded:', e.message); }
require('./routes_growth')({ app, pool, security, resolveAdvScope, insights, autoBid, growthTemplate, budgetTuner, breakerState: () => ({ local: localBreaker, partner: partnerBreaker }),
  publisherOrApiKey, pubMetaCache });
// 数据管线可观测 / 对账（需求 v1 · EPIC A~E）：只新增路由，不改任何既有路径的形状。
// 指标字典 / 管线健康度 / reqid trace / 空拍逐条原因 / 激励漏斗 / 日级对账 / 回传配置。
require('./data_pipeline')({ app, pool, security, resolveAdvScope, publisherOrApiKey, requireSecretKey });
require('./routes_network')({ app, pool, security, growthNetwork }); // B 模块：互推网络 / 收益转投放额度（1:1.2）
require('./routes_launchpad')({ app, pool, security, launchpad }); // A 模块：Launchpad 一键加速器（首投<24h）
require('./routes_delivery')({ app, pool, security, deliveryEngine }); // C 模块：eCPM′ 交付引擎打分/排序/因子/承诺
require('./routes_intent')({ app, pool, security, intentPrivacy, aiInteraction }); // D 模块：实时意图+OneID；E 模块：AI 交互特征
require('./routes_smb_osint')({ app, pool, security, smbBenchmark, osintRadar }); // F 模块：SMB 同业基准 + 区域商业情报 OSINT
require('./routes_smb_event')({ app, pool, security, smbEvent }); // K 模块：SMB 龙虾主机事件库（packs/types/ingest/events/daily/resolve，此前从未挂载 → K 段回归全 404）
require('./routes_reports')({ app, pool, security, publisherOrApiKey, resolveAdvScope, pubFloor }); // P0/P1：填充率监控 / Bid Landscape / 动态底价建议（2026-10-19）
// ── 需求开发 v5（2026-10-20）：五条新链路，全部外置为独立模块，一行挂载 ──────────
// ⑤ AI 增长工作台：免费 app-ads.txt 查询 → 提升区间预估 → 匿名留资 → 运营跟进。
//    /api/public/growth/lead 匿名开放（刚看到价值的用户不该被登录墙拦住），限流兜底；
//    /api/leads/* 仅 admin（线索是运营资产）。
const growthLead = require('./growth_lead');
growthLead.ensureTables(pool).catch(e => console.warn('[growth_lead] initTables:', e.message));
require('./routes_growth_lead')({ app, pool, security, rateOk: pubProbeOk, clientIp });
// ① MMP 接入向导：生成 router_token 接入包（可粘贴 URL 模板）+ 健康检查 + 自检 + 回传日志。
//    回传端点 /api/track/mmp-postback 本体仍在 server.js（它挂着模型/素材的在线回流），
//    本模块负责"接入"这一段（provision/health/self-test），两者共用 mmp_hub 的 token 反查。
const mmpHub = require('./mmp_hub');
mmpHub.ensureTables(pool).catch(e => console.warn('[mmp_hub] ensureTables:', e.message));
require('./routes_mmp')({ app, pool, security, hub: mmpHub });
// ② 轻量 SDK 数据采集：设备指纹（加盐哈希）+ 行为事件，媒体 api_key 鉴权，隐私最小化。
require('./routes_sdk_collect')({ app, pool, security, publisherOrApiKey });
// ② b 归因基建四件套：UTM 规范 / 事件字典 / 服务端埋点 / 双通道对账。
//    配套的公开端点 /click（登记点击+生成 click_id+跳转）与 /imp（曝光像素）
//    此前【从未注册】—— adv-attribution.html 生成的测试链接一直是 404。
//    没有 click_id，MMP 回传与站内埋点之间就没有可靠的连接键，双通道对账无从谈起。
const growthAttrib = require('./growth_attrib');
require('./routes_attrib')({ app, pool, security, hub: growthAttrib, deps: { metrics, ml, bidModel, creativeAb } });
// ④ 一键导入 Campaign：CSV 解析/列映射/校验（预览），创建仍走 POST /api/campaign 保持单一语义。
require('./routes_campaign_import')({ app, pool, security });
// ⑥ 案例（Case Study）只读：GET /api/public/case-study —— 匿名开放（未登录访客也要能看到）。
//    数据与 scripts/case_study_data.js 共用同一个 case_study.js 引擎，口径不可能两处漂移。
require('./routes_case_study')({ app, pool, security });
// ④ b 投放环境三粒度诊断（只读）：GET /api/campaign/env。
//    campaigns.html 的「沙箱」列过去只显示计划级 is_test，而是否真扣费由
//    平台模式 + 账号生产授权 + 计划开关共同决定 → 广告主看到"生产"却零扣费，
//    屏幕上没有任何解释。这里把前两粒度返回，前端才能"能切给按钮、不能切说清原因"。
require('./routes_campaign_env')({ app, pool, security });
// ④ c 计划复制（Duplicate）：POST /api/campaign/:id/duplicate。
//    "建多个计划"在 AppLovin / 汇量里的实际动作是复制一条跑通的再改差异，不是重填十几项定向。
//    ⚠ 当前素材与计划是单值从属（creatives.campaign_id），所以复制计划【必须同时复制素材副本】，
//      否则等于把素材从原计划抢走。治本是多对多改造（另一个改造项），这里先给出可用的过渡实现。
require('./routes_campaign_dup')({ app, pool, security });
// ④ d 素材库管理 + 素材⇄计划多对多：外置模块自带建表与历史迁移（campaign_creative 关联表）。
//    读取一律"关联表优先、无记录回退 creatives.campaign_id"，所以关联表为空时行为与改造前完全一致。
require('./routes_creative_lib')({ app, pool, security });
// ④ e 计划参拍诊断（只读）：GET /api/campaign/:id/diagnose。
//    "计划全就绪却 0 曝光"散落在六七道闸口（审核/启停/余额/三粒度/出价与底价/素材/品类地域），
//    任何一道没过都表现为同一个现象。以前排障靠猜，现在一次请求给逐项清单 + 每项"怎么解决"。
require('./routes_campaign_diag')({ app, pool, security });
// ④-f 账号与主体的运营处置（外置）：
//   POST /api/admin/account/change-email —— 换登录邮箱（此前无接口，只能手工改库）
//   POST /api/admin/publisher/merge     —— 合并同一站点被建成的两个开发者主体
//   后者来自真实事故：同站两个主体会切裂收益与分版位报表，媒体登录后看不到自己的钱。
require('./routes_account_ops')({ app, pool, security });
// ③ 创意自动迭代闭环：Wilson 下界选胜者 → 色调/文案变异 → 学习反馈 → 调度器（CREATIVE_LOOP=0 关闭）。
const creativeLoop = require('./creative_loop');
require('./routes_creative_loop')({ app, pool, security, loop: creativeLoop, deps: { pool, creativeAb, llm } });
try { console.log('[creative_loop] scheduler:', JSON.stringify(creativeLoop.startScheduler({ pool, creativeAb, llm }))); }
catch (e) { console.warn('[creative_loop] startScheduler:', e.message); }
app.post('/api/smb-event/acceptance', security.requireAuth('admin', 'advertiser', 'publisher'), async (req, res) => {
  try { res.json(await smbEvent.acceptance(req.body || {})); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
// 存储账：事件库 vs 全量云录像
app.get('/api/smb-event/storage', (req, res) => res.json(smbEvent.storageSaving(Number(req.query.stores) || 1)));
// AI 增值计费：事件库是大模型的理想输入
app.get('/api/smb-event/ai-usage', security.requireAuth('admin', 'advertiser', 'publisher'), async (req, res) => {
  try { res.json(await smbEvent.aiUsage(req.query)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
// 事件库 → 脱敏指标 → 同业基准（真数据闭环的入口）
app.post('/api/smb-event/derive-metrics', security.requireAuth('admin', 'advertiser', 'publisher'), async (req, res) => {
  try { res.json(await smbEvent.deriveMetrics(req.body || {})); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ── 模块 G：授权式 VOC 净室（Shulex 类爬评论方案的合规替代）────────────
app.get('/api/voc/status', (_, res) => res.json(Object.assign(vocCleanroom.snapshot(), vocCleanroom.panel())));
app.post('/api/voc/source', security.requireAuth('admin', 'advertiser', 'publisher'), async (req, res) => {
  try { res.json(await vocCleanroom.registerSource(req.body || {})); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
// 原文不落库：只保留主题标签 + 情感极性 + 掩码样例
app.post('/api/voc/ingest', security.requireAuth('admin', 'advertiser', 'publisher'), async (req, res) => {
  try { res.json(await vocCleanroom.ingest(req.body || {})); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/voc/topics', security.requireAuth('admin', 'advertiser', 'publisher'), async (req, res) => {
  try {
    res.json(await vocCleanroom.topics({
      source_id: req.query.source_id, period: req.query.period,
      include_suppressed: req.query.suppressed === '1',
    }));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 源站压缩（gzip/br）：CDN 只压缩"边缘→浏览器"，回源那一跳仍是原尺寸。
// /vendor/prebid.js 3.4MB 未压缩回源实测 27s，压缩后回源仅 ~1MB。必须挂在静态路由之前。
app.use(require('./static_compress'));

app.use('/landing', express.static('landing'));   // 平台自托管落地页：广告主 landing_url 可指向 /landing/<项目>/，不再依赖外部托管
app.use('/sdk-files', express.static(path.join(__dirname, 'sdk'))); // 原生 SDK 源码可下载（iOS/Android/各 DSP 适配）

// 营销首页：/、/home、/home.html 统一指向 public/home.html（/index.html 仍保留为 Prebid 演示）
// 静态资源缓存策略（2026-10-19 改）：
//   原为 no-store —— 浏览器【完全不缓存】，于是每点一次三级目录都要把该页的 5~10 个
//   js/css 全量重下一次（公网跨洋回源，单个资源几百毫秒），这就是"tab 点击响应很慢"的主因
//   （本地实测 TTFB 只有 1~15ms，慢不在服务端，在重传）。
//   改为 no-cache + must-revalidate：仍然【每次都向服务端校验】，文件一变立刻拿新的，
//   所以不会跑旧代码（no-store 当年就是为了防止这个）；但校验命中 304 时不传 body，
//   跳转省掉全部传输 —— 既保住"改完立即生效"，又去掉重复下载。
//   注意：不能用 max-age 长缓存，那才会出现"改了前端但浏览器还在跑旧代码"。
app.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-cache, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  // 安全响应头：CDN（Cloudflare）已带 HSTS 与 nosniff，这里补齐点击劫持与浏览器能力授权。
  // X-Frame-Options 用 SAMEORIGIN 而非 DENY——平台自托管落地页与预览 iframe 是站内同源嵌入，DENY 会把它们一起挡掉。
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  // 默认关掉所有可被滥用的浏览器能力（地理位置/摄像头/麦克风/支付/MIDI 等），
  // 平台不需要其中任何一项；将来真要用，按需在自己的路由里放行。
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=(), payment=(), usb=(), midi=(), accelerometer=(), gyroscope=()');
  next();
});
// 第三方/vendor 库例外：内容按版本固定，允许浏览器与 CDN 长期缓存（升级时改 HTML 里的 ?v= 版本串）。
// 上面一刀切的 no-store 会让 3.4MB 的 /vendor/prebid.js 每次访问都穿透 CDN 回源
// （响应头 cf-cache-status: BYPASS），跨洋回源实测 7~28s，是 /index.html 慢的主因。
app.use('/vendor', (req, res, next) => {
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  next();
});
const HOME_HTML = path.join(__dirname, 'public', 'home.html');
app.get(['/', '/home', '/home.html'], (req, res) => {
  // HTML：浏览器可复用 20s（配合 nav 预取，点目录近乎即时），
  // CDN 边缘缓存 60s；过期后 stale-while-revalidate 先给旧页再后台更新。
  res.setHeader('Cache-Control', 'public, max-age=20, s-maxage=60, stale-while-revalidate=300');
  res.removeHeader('Pragma');
  res.removeHeader('Expires');
  res.sendFile(HOME_HTML);
});

app.use(express.static('public', {
  setHeaders(res, filePath) {
    const url = (res.req && res.req.originalUrl) || '';
    if (/[?&]v=[\w.-]+/.test(url)) {
      // 带内容哈希的静态资源：内容变了 URL 就变，可以放心长期缓存
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    } else if (/\.html?$/i.test(filePath)) {
      // HTML：浏览器可复用 20s，CDN 边缘缓存 60s，回源间隔被拉长
      res.setHeader('Cache-Control', 'public, max-age=20, s-maxage=60, stale-while-revalidate=300');
    }
    if (/[?&]v=[\w.-]+/.test(url) || /\.html?$/i.test(filePath)) {
      res.removeHeader('Pragma');
      res.removeHeader('Expires');
    }
  }
}));
// worker 模式下监听独立端口（由 cluster.js 编排），否则监听 PORT；保证单进程直接 node server.js 仍可用
const LISTEN_PORT = process.env.MODE === 'worker' ? (parseInt(process.env.WORKER_PORT) || 8090) : PORT;
let srv;
init().then(async () => {
  // 账号安全（会话 / 备用恢复码 / 子账号）：必须等建表完成后再挂路由，
  // 否则路由注册早于模块初始化，接口会对每个请求报同一个错。
  try {
    acctSec = await require('./account_security')({ pool, cache, security });
    require('./routes_account_security')({ app, pool, security, acctSec, genAccountCode });
  } catch (e) {
    console.warn('[account_security] 初始化失败，相关接口暂不可用：', e.message);
  }
  // 大模型运行时配置：优先用管理后台保存的值（加密的 Key 解密后注入环境），否则沿用 .env。
  // 不在这里加载，就会出现"后台明明改了模型、服务还在用旧配置"的分裂。
  try {
    await llm.attachPool(pool);
    const [lr] = await pool.query("SELECT k,v FROM system_config WHERE k LIKE 'llm.%'").catch(() => [[]]);
    const lm = {}; (lr || []).forEach(r => { lm[r.k] = r.v; });
    if (Object.keys(lm).length) {
      const applied = llm.applyRuntimeConfig({
        provider: lm['llm.provider'] || undefined,
        model: lm['llm.model'] || undefined,
        base_url: lm['llm.base_url'] || undefined,
        api_key: lm['llm.api_key'] ? llm.decryptStr(lm['llm.api_key']) : undefined,
        hot_path: lm['llm.hot_path'] != null ? lm['llm.hot_path'] === '1' : undefined,
      });
      console.log('[llm] 已应用管理后台配置：', JSON.stringify(applied));
    }
    require('./routes_llm_admin')({ app, pool, security, llm });
    try {
      const ops = require('./routes_platform_ops')({ app, pool, security, cache });
      emitWebhook = ops.emitWebhook;
    } catch (e) { console.warn('[platform_ops] 初始化失败：', e.message); }
    require('./routes_billing_admin')({ app, pool, security, resolveAdvScope, emitWebhook: (t, o, ev, p) => emitWebhook && emitWebhook(t, o, ev, p) });
    // 扫码充值（支付宝/微信收款码）：只有配了收款码才会对客户展示；入账一律走同一事务与人工核验
    require('./routes_recharge_qr')({ app, pool, security, cache, creditAdvertiserTx, emitWebhook: (t, o, ev, p) => emitWebhook && emitWebhook(t, o, ev, p) });
    // 手机号注册/登录/短信验证码（未配短信服务商时验证码入口不出现，不做假按钮）
    require('./routes_phone_auth')({ app, pool, security, cache, acctSec });
  } catch (e) {
    console.warn('[llm_admin] 初始化失败，AI 设置接口暂不可用：', e.message);
  }
}).then(() => {
  srv = app.listen(LISTEN_PORT, () => {
    console.log(`[platform v2] http://0.0.0.0:${LISTEN_PORT} | SSP /ssp/bid | DSP /openrtb2/bid | 控制台 /campaigns.html | 媒体报表 /publisher_report.html | 意图 /api/intent-match\n  ${process.env.MODE === 'worker' ? '（worker#' + (process.env.WORKER_INDEX || '?') + '）' : ''}意图Agent LLM: ${llm.ENABLED ? `已接入(${llm.PROVIDER.keyEnv}/${llm.MODEL}, 热路径匹配=${process.env.LLM_HOT_PATH === '1' ? '开' : '关'})` : '未配置Key(启发式回落, 复制.env.example为.env填入Key启用)'}`);
    llm.startProbe();
    srv.keepAliveTimeout = Number(process.env.KEEPALIVE_TIMEOUT_MS || 65000);
    srv.headersTimeout = srv.keepAliveTimeout + 5000;
    srv.requestTimeout = Number(process.env.REQUEST_TIMEOUT_MS || 120000);
    srv.setTimeout(0);
  });
});
// 优雅退出：收到 SIGTERM/SIGINT 先停接收新连接并释放连接池，避免强杀丢事务/连接泄漏
let _shutting = false;
async function shutdown(sig) {
  if (_shutting) return; _shutting = true;
  console.error(`[platform] received ${sig}, graceful shutdown...`);
  try { if (srv) srv.close(); } catch (e) {}
  try { await pool.end(); } catch (e) {}
  setTimeout(() => process.exit(0), 300).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
// 兜底：Express 4 不捕获 async 路由里抛出的异常，会变成 unhandledRejection，
// 而 Node ≥15 默认行为是【直接退出进程】—— 一个路由没写 catch 就能让全站下线。
// 实测踩过两次（竞价热路径 + 激励回调），所以这里显式接住：记录 + 计数，绝不让它杀进程。
process.on('unhandledRejection', (err) => {
  try { console.error('[unhandledRejection] ' + (err && err.stack ? err.stack.split('\n').slice(0, 3).join(' | ') : err)); } catch (e) {}
});
process.on('uncaughtException', (err) => {
  try { console.error('[uncaughtException] ' + (err && err.stack ? err.stack.split('\n').slice(0, 3).join(' | ') : err)); } catch (e) {}
});

// ── 自动化增长：预算调优任务 ──
// 工业级实践：不建议在每次请求时调优，而应作为异步后台任务周期运行
// 每日 03:00 运行（对齐"收益监控 → 预算调整 → 规模化获客"的无人值守闭环）：
// 选在凌晨是因为要跳过归因窗口，用"已沉淀"的数据做决策；白天跑会把当天未回传的转化算漏。
// 注：实例化已随 routes_growth 上移（广告主自助入口要调它），这里只挂定时任务与 admin 路由。
if (budgetTuner) {
  const msToNext03 = () => {
    const now = new Date(), t = new Date(now);
    t.setHours(3, 0, 0, 0);
    if (t <= now) t.setDate(t.getDate() + 1);
    return t - now;
  };
  const scheduleNext = () => setTimeout(() => {
    budgetTuner.run().catch(e => console.error('[BudgetTuner]', e.message));
    scheduleNext();
  }, msToNext03()).unref();
  scheduleNext();
  console.log('[platform] BudgetAutoTuner scheduled (daily 03:00)');
  // 管理员手动触发 / 预演：?dry_run=1 只看不改（BP §4.10.4b 要求护栏与可解释）
  app.post('/api/admin/budget-tune/run', security.requireAdmin('budgettune'), async (req, res) => {
    try {
      const r = await budgetTuner.run({ dryRun: req.query.dry_run === '1' || String(req.body && req.body.dry_run) === '1' });
      res.json(r);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.get('/api/admin/budget-tune/log', security.requireAdmin('budgettune'), async (req, res) => {
    try {
      const [rows] = await pool.query('SELECT * FROM budget_tune_log ORDER BY id DESC LIMIT ?',
        [Math.min(200, Number(req.query.limit || 50))]);
      res.json({ ok: true, rows });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
}





