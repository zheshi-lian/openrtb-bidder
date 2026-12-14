// trust.js —— 供给信任层：ads.txt / app-ads.txt / sellers.json（IAB 标准）
//
// 为什么这是 Tier 0 而不是"锦上添花"：
//   买方（尤其 AppLovin/Google/Meta 这类大 DSP）在采买前会做 supply chain 校验。
//   没有 ads.txt / sellers.json，你的流量在买方眼里是"未授权库存"——
//   结果不是"不买"，而是"压价买"或"只投放低价值广告"。这是真金白银的 eCPM 折损。
//
// 三件套分工：
//   · ads.txt      —— 由【媒体方】在自己域名根路径声明"谁有权卖我的库存"（权威在媒体）
//   · app-ads.txt  —— 同上，面向 App（多一个 App Store ID 维度）
//   · sellers.json —— 由【交易所/中介】声明"我代表哪些媒体在卖"（权威在我们）
//   三者交叉校验：媒体 ads.txt 里有我们的域名+seller_id，且我们的 sellers.json 里有该媒体，
//   这条供给才算 authorized。缺任一半 = 未授权库存。

const crypto = require('crypto');

const OUR_DOMAIN = process.env.EXCHANGE_DOMAIN || 'dellai.xyz';
const OUR_SELLER_ID = process.env.EXCHANGE_SELLER_ID || '1';
const CONTACT_EMAIL = process.env.TRUST_CONTACT || '14363238@qq.com';
// TAG-ID（证书颁发机构）必须是 16 位十六进制；没有就省略第 4 字段。
// 之前默认 'iabtechlab.com' 不是合法 TAG-ID，会被买方判为格式错误。
const CERT_AUTHORITY = process.env.TRUST_CERT_AUTHORITY || '';
// Google AdSense（Web 端第三方展示广告）：拿到 pub-XXXXXXXXXXXXXXXX（16 位数字）后填进
// GOOGLE_ADSENSE_PUB_ID，/ads.txt 才会输出 google.com 授权行。
// 没填或格式不对时【不输出】——宁可少一行，也不出一行格式错的让 Google/买方判无效。
const GOOGLE_PUB_ID = String(process.env.GOOGLE_ADSENSE_PUB_ID || '').trim();
const GOOGLE_PUB_ID_OK = /^pub-\d{16}$/.test(GOOGLE_PUB_ID);
const GOOGLE_TAG_ID = 'f08c47fec0942fa0';   // Google 的 TAG-ID，固定值

let pool = null;
function attachPool(p) { pool = p; }

async function initTables() {
  if (!pool) return;
  await pool.query(`CREATE TABLE IF NOT EXISTS supply_trust (
    domain VARCHAR(160) PRIMARY KEY,
    app_id VARCHAR(128) DEFAULT '',
    seller_id VARCHAR(64) DEFAULT '',
    seller_type VARCHAR(24) DEFAULT 'PUBLISHER',
    is_confidential TINYINT DEFAULT 0,
    ads_txt_status VARCHAR(16) DEFAULT 'unknown',
    app_ads_txt_status VARCHAR(16) DEFAULT 'unknown',
    relationship VARCHAR(16) DEFAULT '',
    tag_id VARCHAR(64) DEFAULT '',
    raw TEXT, checked_at BIGINT DEFAULT 0, note VARCHAR(255) DEFAULT ''
  )`).catch(() => {});
  // 【修复】sellersJson() 会 SELECT name，而这张表的 CREATE 从未定义 name 列 →
  // 查询抛 "Unknown column 'name'" 被 catch 静默吞掉，sellers.json 永远只剩交易所自己一条，
  // 已入驻媒体在买方 supply chain 校验里一律判「未授权库存」（直接折损 eCPM）。
  await pool.query("ALTER TABLE supply_trust ADD COLUMN name VARCHAR(160) DEFAULT ''").catch(() => {});
  // 需求 v1 · D3：app-ads.txt 第二列要填媒体的 App Store ID（数字），此前 apps 表没有这一列
  // → 生成的 app-ads.txt 要么空着要么编造数字，两者都会让买方校验失败。
  await pool.query("ALTER TABLE apps ADD COLUMN app_store_id VARCHAR(32) DEFAULT ''").catch(() => {});
  // 媒体声明的"授权卖方"记录（我们爬到对方 ads.txt 后落库，供交叉校验）
  await pool.query(`CREATE TABLE IF NOT EXISTS supply_auth_line (
    id BIGINT AUTO_INCREMENT PRIMARY KEY, domain VARCHAR(160), file VARCHAR(16),
    seller_domain VARCHAR(160), account_id VARCHAR(64), relationship VARCHAR(16),
    tag_id VARCHAR(64), app_id VARCHAR(128) DEFAULT '', checked_at BIGINT DEFAULT 0,
    UNIQUE KEY uk_line (domain, file, seller_domain, account_id, app_id)
  )`).catch(() => {});
}

// ───────── 解析 ─────────
// ads.txt 规范：
//   每行： <域名>, <账号ID>, <关系 DIRECT|RESELLER>, <TAG-ID(可选)>
//   # 开头为注释；key=value 行为变量（contact / subdomain / marketplaceurl / inventorypartnerdomain）
function parseAdsTxt(text) {
  const out = { records: [], variables: {}, errors: [] };
  String(text || '').split(/\r?\n/).forEach((rawLine, i) => {
    const line = rawLine.split('#')[0].trim();
    if (!line) return;
    if (/^[a-zA-Z_]+=/.test(line) && line.indexOf(',') === -1) {
      const idx = line.indexOf('=');
      out.variables[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
      return;
    }
    const p = line.split(',').map(s => s.trim()).filter((s, j, arr) => j < 3 || s !== '');
    if (p.length < 3) { out.errors.push({ line: i + 1, text: rawLine, why: 'FIELD_COUNT' }); return; }
    const rec = { domain: p[0].toLowerCase(), accountId: p[1], relationship: String(p[2] || '').toUpperCase() };
    if (rec.relationship !== 'DIRECT' && rec.relationship !== 'RESELLER') {
      out.errors.push({ line: i + 1, text: rawLine, why: 'BAD_RELATIONSHIP' }); return;
    }
    if (p[3]) rec.tagId = p[3];
    out.records.push(rec);
  });
  return out;
}

// app-ads.txt：字段1=广告系统域名，字段2=媒体 App Store ID（数字），字段3=关系，字段4=证书颁发机构
function parseAppAdsTxt(text) {
  const out = { records: [], variables: {}, errors: [] };
  String(text || '').split(/\r?\n/).forEach((rawLine, i) => {
    const line = rawLine.split('#')[0].trim();
    if (!line) return;
    if (/^[a-zA-Z_]+=/.test(line) && line.indexOf(',') === -1) {
      const idx = line.indexOf('=');
      out.variables[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
      return;
    }
    const p = line.split(',').map(s => s.trim());
    if (p.length < 3) { out.errors.push({ line: i + 1, text: rawLine, why: 'FIELD_COUNT' }); return; }
    const rec = { domain: p[0].toLowerCase(), appId: p[1], relationship: String(p[2] || '').toUpperCase() };
    if (rec.relationship !== 'DIRECT' && rec.relationship !== 'RESELLER') {
      out.errors.push({ line: i + 1, text: rawLine, why: 'BAD_RELATIONSHIP' }); return;
    }
    if (!/^\d+$/.test(rec.appId)) { out.errors.push({ line: i + 1, text: rawLine, why: 'BAD_APP_ID' }); return; }
    if (p[3]) rec.certAuthority = p[3];
    out.records.push(rec);
  });
  return out;
}

// ───────── 生成（我方对外提供的文件）─────────
// ads.txt：声明"我(dellai.xyz)的库存由谁卖"——我们自己就是交易所，所以 DIRECT 指向自己
function adsTxtContent(extraRecords = []) {
  const lines = [
    `# ads.txt — ${OUR_DOMAIN}`,
    `# 由 ADX 自动生成；更新时间 ${new Date().toISOString()}`,
    `contact=${CONTACT_EMAIL}`,
    `${OUR_DOMAIN}, ${OUR_SELLER_ID}, DIRECT${CERT_AUTHORITY ? ', ' + CERT_AUTHORITY : ''}`,
  ];
  // 自己域名上的第三方广告（AdSense）也是「谁有权卖我的库存」的一部分，必须在 ads.txt 里声明，
  // 否则 Google 侧会按「未声明授权卖方」处理该域名的广告请求。
  if (GOOGLE_PUB_ID_OK) lines.push(`google.com, ${GOOGLE_PUB_ID}, DIRECT, ${GOOGLE_TAG_ID}`);
  extraRecords.forEach(r => lines.push(`${r.domain}, ${r.accountId}, ${r.relationship}${r.tagId ? ', ' + r.tagId : ''}`));
  return lines.join('\n') + '\n';
}

function appAdsTxtContent(extraRecords = []) {
  const lines = [
    `# app-ads.txt — ${OUR_DOMAIN}`,
    `# 由 ADX 自动生成；更新时间 ${new Date().toISOString()}`,
    `contact=${CONTACT_EMAIL}`,
    // 防反复误报（10-31/11-18 两轮走查都把「无 seller 行」当缺口）：IAB 规范里 app-ads.txt
    // 第二列必须是 App Store 数字 ID，且只对 App 库存有定义——dellai.xyz 当前是纯 Web 站点
    // （无上架 App），本文件合法地只有 contact 行。接入 App 库存后由 extraRecords 自动补行。
    `# 纯 Web 站点：无 App Store 库存，按 IAB 规范无需 seller 行（ads.txt 见同目录）`,
  ];
  extraRecords.forEach(r => lines.push(`${r.domain || OUR_DOMAIN}, ${r.appId}, ${r.relationship}${r.certAuthority ? ', ' + r.certAuthority : ''}`));
  return lines.join('\n') + '\n';
}

// 测试 / 演示媒体不应出现在公开 sellers.json：买方会把它当成“测试流量”，
// 连带压低真实库存的信任分。默认过滤，只有显式 SELLERS_INCLUDE_DEMO=1 才保留。
// 域名口径与 verify_supply_trust 的 I9 审计一致（含 test/demo/localhost 子串）——
// 漏网实测：iso-test-23269.com 名称干净、只有域名带 test，此前只查 demo. 前缀没拦住。
// 误伤面：含 test 子串的真实域名（contest.io 一类）会被排除，但被排除项会进
// sellersAudit（DEMO_OR_TEST），运营核对后可换域名重新入驻 —— 宁可少报，不可掺假。
function isDemoIdentifier(name, domain) {
  if (String(process.env.SELLERS_INCLUDE_DEMO || '') === '1') return false;
  const d = String(domain || '').toLowerCase();
  const n = String(name || '').toLowerCase();
  // 2026-11-19 补漏：p1p3-* 走查夹具（名称"P1P3走查"、域名 p1p3-*.com）两列都不含
  // test/demo 子串，曾穿透本规则进入公开 sellers.json 17 条（买方视角=测试流量掺假）。
  // 名称侧补工程夹具用词：走查/压测/冒烟/夹具——真实业务主体不会用这些词命名。
  return /(^|\.)demo\./.test(d) || /test|demo|localhost/.test(d) || /测试|压测|走查|冒烟|夹具|演示|样例|test|demo/.test(n);
}

/**
 * sellers.json —— 宣告我们作为交易所代表哪些卖方在卖库存（买方据此校验 ads.txt）
 * ---------------------------------------------------------------
 * ⚠ 此前这里是错的，而且错在最要命的地方：
 *   ① 卖家数组写在 `identifiers` 字段下，而 IAB 规范要求的字段名是 **`sellers`**。
 *      买方解析器读 `sellers` → 空数组 → 判定"全部库存未授权" → 不出价或只投低价值广告。
 *      服务端不报错、不全报警，表面一切正常 —— 属于代价最高的一类 bug：eCPM 直接折损。
 *   ② `version` 写成 "1"，规范要求 "1.0"（部分解析器严格校验）。
 *   ③ `identifiers` 另有含义，是 [{"name":"TAG-ID","value":"..."}] 形态的组织标识，
 *      没有就【省略】，不要塞别的东西，也不要瞎填。
 *   ④ 同一 domain 曾同时以 INTERMEDIARY 与 PUBLISHER 出现两条，且与 ads.txt 里的 DIRECT 自相矛盾。
 *
 * 收录纪律（宁可少，不可假）：公开文件里的每一条都必须真实、可解析、可验证。
 * 演示/测试媒体一旦混入，买方会把【整份】流量当测试流量看待（连带压真实库存的价），
 * 所以默认严格剔除，运营要放行必须显式开 SELLERS_INCLUDE_DEMO=1 并对后果负责。
 */
async function sellersJson() {
  // ===== 收集候选 + 逐条落排除原因（审计用，不写进公开文件）=====
  const cands = [];      // { domain, name, seller_id, seller_type, is_confidential, source, status }
  const excluded = [];   // { domain, source, reason }
  const push = (dom, name, sid, type, confidential, source, status) => {
    const d = normDomain(dom);
    if (!d) return;
    cands.push({ domain: d, name: String(name || '').trim(), seller_id: String(sid || '').trim(),
      seller_type: String(type || '').trim(), is_confidential: Number(confidential) ? 1 : 0, source, status });
  };
  const skip = (dom, source, reason) => { const d = normDomain(dom); if (d) excluded.push({ domain: d, source, reason }); };

  if (pool) {
    try {
      const [rows] = await pool.query(
        "SELECT domain, name, seller_id, seller_type, is_confidential, ads_txt_status FROM supply_trust");
      // 明确「未授权」的不进公开文件：媒体 ads.txt 里没有我们的域名，
      // 出条授权=未通知对方自己单方 claim，买方一交叉校验就露馅，不如干净地不写。
      rows.forEach(r => {
        if (String(r.ads_txt_status || '') === 'unauthorized') return skip(r.domain, 'supply_trust', 'ADS_TXT_UNAUTHORIZED');
        push(r.domain, r.name, r.seller_id, r.seller_type, r.is_confidential, 'supply_trust', String(r.ads_txt_status || 'unknown'));
      });
    } catch (e) { excluded.push({ domain: '(all)', source: 'supply_trust', reason: 'QUERY_FAIL: ' + e.message }); }
    try {
      const [pubs] = await pool.query('SELECT domain, name FROM publishers WHERE status=1');
      pubs.forEach(p => push(p.domain, p.name, '', 'PUBLISHER', 0, 'publishers', 'status=1'));
    } catch (e) { excluded.push({ domain: '(all)', source: 'publishers', reason: 'QUERY_FAIL: ' + e.message }); }
  }

  // ===== 自己必须【第一个】占位：它同时被 ads.txt 与 schain 引用，三处必须完全一致 =====
  // 实测踩过：自身条目此前走 shortId(domain) 得到 S5ac7ee01f5，而 ads.txt 里写的是
  // `dellai.xyz, 1, DIRECT`、schain 最后一跳 sid=1 → 买方拿 '1' 回来查 sellers.json 查不到
  // → 连自家流量都被判未授权。自身必须固定用 OUR_SELLER_ID，且不能被别人抢号。
  const our = normDomain(OUR_DOMAIN);
  const ourType = String(process.env.EXCHANGE_SELLER_AS_INTERMEDIARY || '') === '1' ? 'INTERMEDIARY' : 'PUBLISHER';
  // 类型取 PUBLISHER（我们是自有流量的拥有者，与 ads.txt 的 DIRECT 一致）；
  // "我们同时是中介"由 schain 的最后一跳表达，不需要在同一 domain 下再插一条 INTERMEDIARY。
  let ourName = String(process.env.TRUST_OUR_NAME || '').trim();
  for (const c of cands) { if (c.domain === our && c.name) { ourName = ourName || c.name; break; } }
  const byDomain = new Map();
  const usedIds = new Set([OUR_SELLER_ID]);
  byDomain.set(our, {
    domain: our, name: ourName || our, seller_id: OUR_SELLER_ID, seller_type: ourType,
    is_confidential: 0, source: 'self', status: 'own',
  });

  // ===== 清洗：过滤 → 去重 → 校验 =====
  for (const c of cands) {
    if (c.domain === our) { continue; }   // 自身已占位，其来源只取 name，不产生第二条
    if (isDemoIdentifier(c.name, c.domain)) { skip(c.domain, c.source, 'DEMO_OR_TEST'); continue; }
    if (!isRegistrable(c.domain)) { skip(c.domain, c.source, 'NOT_REGISTRABLE_DOMAIN'); continue; }
    if (['PUBLISHER', 'INTERMEDIARY', 'BOTH'].indexOf(c.seller_type) < 0) {
      // 规范只认这三个值；脏数据不猜、不静默改成 PUBLISHER（那会把责任关系改错）
      skip(c.domain, c.source, 'BAD_SELLER_TYPE: ' + (c.seller_type || '(empty)')); continue;
    }
    if (byDomain.has(c.domain)) { skip(c.domain, c.source, 'DUPLICATE_DOMAIN'); continue; }
    c.seller_id = uniqueId(c.seller_id || shortId(c.domain), usedIds);
    c.name = c.name || c.domain;
    byDomain.set(c.domain, c);
  }

  const sellers = [...byDomain.values()].map(c => {
    const o = {
      'seller_id': c.seller_id,
      'seller_type': c.seller_type,
      'is_confidential': c.is_confidential,
      'name': c.name,
      'domain': c.domain,
    };
    if (process.env.SELLERS_WITH_EXT === '1') o['ext'] = { '_source': c.source, '_ads_txt_status': c.status };
    return o;
  });

  const out = {
    'version': '1.0',
    'contact_email': CONTACT_EMAIL,
    'sellers': sellers,
    'ext': { 'generated_at': Date.now(), 'exchange_domain': OUR_DOMAIN, 'seller_count': sellers.length },
  };
  // contact_address / identifiers 是可选字段：没有真信息就【省略】，绝不编造公司主体或 TAG-ID ——
  // 这俩一旦填错比不填更糟（与 Whois / 认证信息对不上 = 明摆着的红旗）。
  // 运营侧要补：把公司全称与注册地址写进 TRUST_CONTACT_ADDRESS，申请到 TAG-ID 后写进 TRUST_TAG_ID。
  if (String(process.env.TRUST_CONTACT_ADDRESS || '').trim()) {
    out['contact_address'] = String(process.env.TRUST_CONTACT_ADDRESS).trim();
  }
  const tagId = String(process.env.TRUST_TAG_ID || '').trim();
  if (tagId) out['identifiers'] = [{ 'name': 'TAG-ID', 'value': tagId }];

  sellersJson._lastAudit = { included: sellers.length, excluded, generated_at: out.ext.generated_at };
  return out;
}
sellersJson._lastAudit = { included: 0, excluded: [], generated_at: 0 };

/** 审计：为什么某个媒体没进 sellers.json（运营用；不对外公开） */
function sellersAudit() {
  return { ok: true, ...(sellersJson._lastAudit || {}), data_ok: !!pool };
}

/** 根域名规范化：去 scheme / www / 端口 / 路径 / 大小写（规范要求注册域名）*/
function normDomain(d) {
  let s = String(d || '').trim().toLowerCase();
  if (!s) return '';
  s = s.replace(/^https?:\/\//, '');
  s = s.split('/')[0].split('?')[0];
  s = s.replace(/:\d+$/, '');
  s = s.replace(/^www\./, '');
  return s;
}

/** 至少得是一个可解析形态的域名（含点、无空格、无内网/回环） */
function isRegistrable(d) {
  const s = String(d || '');
  if (!s || s.indexOf('.') < 1) return false;
  if (/\s/.test(s)) return false;
  if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.)/.test(s)) return false;
  if (/^[^.]+\.[^.]+$/.test(s)) return true;          // example.com
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(s);
}

/**
 * 构造 SupplyChain（schain）对象 —— 抽成纯函数是为了能回归：
 * 不用真的配置一家外部 DSP 就能验证结构；同时保证 sid 与 sellers.json 用【同一套 shortId 算法】，
 * 否则买方拿着 bid request 里的 sid 回 sellers.json 查不到 → 判未授权。
 * @param {object} existing br.source.ext（上游已有 schain 时返回 null，意思是"别覆盖"）
 * @param {string} rawDomain 本次曝光的站点/应用域名
 */
function buildSchain(existing, rawDomain) {
  if (existing && existing.schain) return null;   // 尊重上游已带的链路，中间及下游不该改写它
  const d = normDomain(rawDomain);
  const nodes = [];
  // 2026-11-19 修复 self-sid bug 的另一半（trust.js 上方 sellers.json 侧已修，此为 schain 侧）：
  // d=本域时此前会多出一个 sid=shortId(本域)=S5ac7ee01f5 的幻影中间跳，而自身条目在
  // sellers.json/ads.txt 里固定 OUR_SELLER_ID=1——买方拿幻影 sid 交叉校验必判"未授权"，
  // 恰是自家流量被自家信任文件误伤。自有库存只保留最终售卖节点。
  // complete 恒为 1：最终节点=我们=最终售卖方，链路天然完整（IAB 语义）。
  if (d && d.indexOf('.') > 0 && d !== normDomain(OUR_DOMAIN)) nodes.push({ asi: d, sid: shortId(d), hp: 1 });
  nodes.push({ asi: OUR_DOMAIN, sid: OUR_SELLER_ID, hp: 1 });
  return { ver: '1.0', complete: 1, nodes };
}

/** seller_id 全局唯一：重复时加后缀（重复会让买方对不上 schain 的 sid） */
function uniqueId(id, used) {
  let x = String(id || '').trim();
  if (!used.has(x)) { used.add(x); return x; }
  let i = 2;
  while (used.has(x + '-' + i)) i++;
  const y = x + '-' + i;
  used.add(y);
  return y;
}

function shortId(domain) {
  return 'S' + crypto.createHash('sha1').update(String(domain)).digest('hex').slice(0, 10);
}

// ───────── 校验（我方爬取媒体方文件）──────────
// 判定"我们是否被该媒体授权卖其库存"：对方 ads.txt 中必须出现 OUR_DOMAIN + 我们认可的账号ID。
//
// ⚠ 需求 v1 · D3 修掉的自伤 bug：accountId 此前【只认 OUR_SELLER_ID（'1'）】。
// 按 IAB 语义，ads.txt 第二列是「媒体在该广告系统里的账号 ID」——也就是我们在
// sellers.json 里给这个媒体分配的 seller_id（通常是 S<hash10>）。
// 于是媒体【照规范正确书写】`dellai.xyz, Sxxxxxxxxxx, DIRECT` 反而被判
// ACCOUNT_MISMATCH → status=unauthorized → 该媒体被 sellers.json 排除 →
// 买方 supply chain 校验失败。写错的（'1'）能过，写对的过不了。
// 现在同时认可：① 交易所自身 ID（兼容存量文件）② 该媒体在 sellers.json 里的 seller_id。
function verifyRecords(records, accountId = OUR_SELLER_ID) {
  const accept = new Set((Array.isArray(accountId) ? accountId : [accountId]).map(x => String(x)).filter(Boolean));
  const mine = records.filter(r => r.domain === OUR_DOMAIN || OUR_DOMAIN.endsWith('.' + r.domain));
  if (!mine.length) return { authorized: false, reason: 'NO_ENTRY' };
  const exact = mine.find(r => accept.has(String(r.accountId)));
  if (!exact) return { authorized: false, reason: 'ACCOUNT_MISMATCH', found: mine.map(r => r.accountId), accepted: [...accept] };
  return { authorized: true, relationship: exact.relationship, tagId: exact.tagId || '', accountId: exact.accountId };
}

/**
 * app-ads.txt 校验：第二列是「媒体的 App Store ID（数字）」，不是账号 ID。
 * 该媒体在 apps 表登记了 app_store_id 时严格匹配（否则任何人都能拿别人的 App ID 声明授权）；
 * 未登记时放行但标 APP_ID_NOT_DECLARED —— 信息缺失不等于未授权，
 * 但也不假装校验过了，标记会随状态一起返回给运营。
 */
async function verifyAppRecords(records, domain) {
  const mine = records.filter(r => r.domain === OUR_DOMAIN || OUR_DOMAIN.endsWith('.' + r.domain));
  if (!mine.length) return { authorized: false, reason: 'NO_ENTRY' };
  let declared = [];
  if (pool) {
    try {
      const [rows] = await pool.query(
        "SELECT COALESCE(app_store_id,'') app_store_id FROM apps WHERE publisher=? AND status=1", [normDomain(domain)]);
      declared = (rows || []).map(r => String(r.app_store_id || '').trim()).filter(Boolean);
    } catch (e) { declared = []; }
  }
  if (!declared.length) {
    return { authorized: true, relationship: mine[0].relationship, certAuthority: mine[0].certAuthority || '',
      appId: String(mine[0].appId || ''), unverified: 'APP_ID_NOT_DECLARED' };
  }
  const set = new Set(declared);
  const exact = mine.find(r => set.has(String(r.appId)));
  if (!exact) return { authorized: false, reason: 'APP_ID_MISMATCH', found: mine.map(r => String(r.appId)), declared };
  return { authorized: true, relationship: exact.relationship, certAuthority: exact.certAuthority || '', appId: String(exact.appId) };
}

/** 某媒体在 sellers.json 里的 seller_id（未登记时按同一套 shortId 算法推导） */
async function sellerIdFor(domain) {
  const d = normDomain(domain);
  if (!d) return '';
  if (pool) {
    try {
      const [rows] = await pool.query('SELECT seller_id FROM supply_trust WHERE domain=?', [d]);
      const s = String((rows && rows[0] && rows[0].seller_id) || '').trim();
      if (s) return s;
    } catch (e) {}
  }
  return shortId(d);
}

async function crawl(domain, kind = 'ads.txt') {
  const d = String(domain || '').replace(/^https?:\/\//, '').replace(/\/.*$/, '').toLowerCase();
  if (!d) return { ok: false, status: 'invalid_domain' };
  const url = `https://${d}/${kind}`;
  let status = 'error', parsed = null, note = '';
  try {
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 8000);
    const r = await fetch(url, { signal: ctrl.signal, redirect: 'follow' });
    clearTimeout(to);
    if (!r.ok) { status = 'missing'; note = 'http ' + r.status; }
    else {
      const text = await r.text();
      parsed = kind === 'app-ads.txt' ? parseAppAdsTxt(text) : parseAdsTxt(text);
      // D3：app-ads.txt 与 ads.txt 的字段语义不同，不能共用同一个校验器。
      //   ads.txt      ：<广告系统域名>, <媒体在该系统的账号ID>, <关系>, <TAG-ID>
      //   app-ads.txt  ：<广告系统域名>, <媒体的 App Store ID(数字)>, <关系>, <证书颁发机构>
      // 此前两者都走 verifyRecords(读 r.accountId)，而 app-ads.txt 解析出来的是 r.appId ——
      // 永远 undefined → 恒判 ACCOUNT_MISMATCH → 媒体按规范写了也永远 unauthorized。
      const v = kind === 'app-ads.txt'
        ? await verifyAppRecords(parsed.records, d)
        : verifyRecords(parsed.records, [OUR_SELLER_ID, await sellerIdFor(d)]);
      status = v.authorized ? 'authorized' : 'unauthorized';
      note = v.reason || '';
      await persistLines(d, kind, parsed.records);
    }
  } catch (e) { status = 'unreachable'; note = String(e.message || e).slice(0, 120); }

  const col = kind === 'app-ads.txt' ? 'app_ads_txt_status' : 'ads_txt_status';
  if (pool) {
    try {
      await pool.query(
        `INSERT INTO supply_trust (domain, ${col}, checked_at, note, raw, relationship, tag_id)
         VALUES (?,?,?,?,?,?,?)
         ON DUPLICATE KEY UPDATE ${col}=VALUES(${col}), checked_at=VALUES(checked_at), note=VALUES(note), raw=VALUES(raw), relationship=VALUES(relationship), tag_id=VALUES(tag_id)`,
        [d, status, Date.now(), note, parsed ? JSON.stringify(parsed.records).slice(0, 60000) : '', parsed ? '' : '', '']);
    } catch (e) {}
  }
  return { ok: status === 'authorized', domain: d, kind, status, note, records: parsed ? parsed.records.length : 0, errors: parsed ? parsed.errors.length : 0 };
}

async function persistLines(domain, kind, records) {
  if (!pool || !records.length) return;
  for (const r of records.slice(0, 500)) {
    await pool.query(
      `INSERT IGNORE INTO supply_auth_line (domain,file,seller_domain,account_id,relationship,tag_id,app_id,checked_at)
       VALUES (?,?,?,?,?,?,?,?)`,
      [domain, kind, r.domain, r.accountId, r.relationship, r.tagId || '', r.appId || '', Date.now()]).catch(() => {});
  }
}

// 交叉校验：对方授权我们 + 我们在 sellers.json 声明对方 → 该供给可被采买
async function supplyChainStatus(domain) {
  const sj = await sellersJson();
  // ⚠ 字段名必须跟着 sellers.json 的规范走：此前读的是旧的 sj.identifiers，
  //    改结构后不跟着改 → 所有媒体的审核结果永远 NOT_IN_SELLERS_JSON（静态不变 false）。
  const d0 = normDomain(domain);
  const inSellers = (sj.sellers || []).some(i => i.domain === d0);
  let trust = null;
  if (pool) {
    try {
      const [[t]] = await pool.query('SELECT * FROM supply_trust WHERE domain=?', [String(domain).toLowerCase()]);
      trust = t || null;
    } catch (e) {}
  }
  const adsOk = trust && trust.ads_txt_status === 'authorized';
  const appOk = !trust || !trust.app_id || trust.app_ads_txt_status === 'authorized';
  return {
    domain, in_sellers_json: inSellers, ads_txt: (trust && trust.ads_txt_status) || 'unknown',
    app_ads_txt: (trust && trust.app_ads_txt_status) || 'unknown',
    authorized: !!inSellers && !!adsOk && appOk,
    gaps: [!inSellers && 'NOT_IN_SELLERS_JSON', !adsOk && 'ADS_TXT_NOT_AUTHORIZED', !appOk && 'APP_ADS_TXT_NOT_AUTHORIZED'].filter(Boolean),
  };
}

// ───────── D3③：seller_id 格式统一 + 测试数据清理 ─────────
// 现状（走查实测）：库里 seller_id 混着 '1' 与 'Saa24a4cd56'，且残留
// 「走查校验（幂等）」这类测试行 —— 公开 sellers.json 里出现测试卖方，
// 买方会把【整份】流量当测试流量看待，连带压真实库存的价。
//
// 统一规则（也是唯一能自洽的规则）：
//   · 交易所自身固定 OUR_SELLER_ID：它同时被我方 /ads.txt 与 schain 最后一跳引用，
//     买方已缓存过这个 ID，改动 = 自家流量立刻被判未授权。
//   · 其余媒体统一为 shortId(domain)（S + sha1 前 10 位），与 buildSchain 的 sid 同源。
// 默认 dry_run（只报告不动库），运营确认后再 ?apply=1。
function looksLikeTestRow(name, domain) {
  const d = String(domain || '').toLowerCase();
  const n = String(name || '').toLowerCase();
  // 域名口径与 isDemoIdentifier / verify_supply_trust I9 保持一致（iso-test-* 这类只有域名露馅的行）
  if (/(^|\.)demo\./.test(d) || /test|demo|localhost/.test(d)) return true;
  return /测试|演示|样例|走查|(^|[^a-z])demo([^a-z]|$)|(^|[^a-z])test([^a-z]|$)/.test(n);
}

async function normalizeSellerIds(opts) {
  const apply = !!(opts && opts.apply);
  const out = { ok: true, apply, our_domain: normDomain(OUR_DOMAIN), our_seller_id: OUR_SELLER_ID,
    would_update: [], would_delete: [], updated: 0, deleted: 0, skipped: 0,
    // 只报告、绝不自动删：删 publisher 会连带掉广告位、收益与账本，是运营手工决策的事。
    demo_publishers: [] };
  if (!pool) { out.ok = false; out.error = 'pool not attached'; return out; }
  let rows = [];
  try {
    const [r] = await pool.query('SELECT domain, name, seller_id FROM supply_trust');
    rows = r || [];
  } catch (e) { out.ok = false; out.error = e.message; return out; }
  const used = new Set([OUR_SELLER_ID]);
  for (const r of rows) {
    const d = normDomain(r.domain);
    if (!d) { out.skipped++; continue; }
    if (looksLikeTestRow(r.name, d)) {
      out.would_delete.push({ domain: d, name: String(r.name || ''), seller_id: String(r.seller_id || '') });
      if (apply) {
        await pool.query('DELETE FROM supply_trust WHERE domain=?', [r.domain]).catch(() => {});
        await pool.query('DELETE FROM supply_auth_line WHERE domain=?', [d]).catch(() => {});
        out.deleted++;
      }
      continue;
    }
    const want = (d === out.our_domain) ? OUR_SELLER_ID : uniqueId(shortId(d), used);
    const cur = String(r.seller_id || '').trim();
    if (cur === want) continue;
    out.would_update.push({ domain: d, from: cur || '(空)', to: want });
    if (apply) {
      const [u] = await pool.query('UPDATE supply_trust SET seller_id=? WHERE domain=?', [want, r.domain]).catch(() => [{}]);
      out.updated += Number(u && u.affectedRows) || 0;
    }
  }
  // publishers 表里的测试/演示主体：sellers.json 生成时已被 isDemoIdentifier 过滤掉，
  // 公开文件是干净的，但源表里留着这些行 —— 下次有人关掉过滤开关就会露出来。
  // 这里只点名，不删（见上）。
  try {
    const [ps] = await pool.query('SELECT domain, name FROM publishers WHERE status=1');
    (ps || []).forEach(p => {
      if (looksLikeTestRow(p.name, p.domain)) {
        out.demo_publishers.push({ domain: normDomain(p.domain), name: String(p.name || '') });
      }
    });
  } catch (e) {}
  return out;
}

module.exports = {
  attachPool, initTables,
  parseAdsTxt, parseAppAdsTxt, verifyRecords, verifyAppRecords, sellerIdFor,
  adsTxtContent, appAdsTxtContent, sellersJson, sellersAudit, buildSchain,
  crawl, supplyChainStatus, shortId, normDomain, uniqueId,
  normalizeSellerIds, looksLikeTestRow,
  OUR_DOMAIN, OUR_SELLER_ID,
};
