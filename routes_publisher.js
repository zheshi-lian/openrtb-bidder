/* routes_publisher.js —— 媒体方（供给）入驻与自服务 API，2026-10-25 从 server.js 拆出
 *
 * 行为不变：块体逐字节搬运，原位置 mount。pubMetaCache/_cfgMemo 与 SSP 模块共享同一 Map 实例
 * （由 server.js 从 routes_ssp 导出后传入），媒体资料变更对竞价热路径即时可见。
 */
'use strict';
// 与 server.js 同一批模块（Node 模块缓存保证同实例）
const crypto = require('crypto');
const llm = require('./llm');
const cache = require('./cache');
const security = require('./security');
const trust = require('./trust');
const sdkIntel = require('./sdk_intel');
const storeIntel = require('./store_intel');
const marketIntel = require('./market_intel');
const crossLink = require('./cross_link');
const aiNative = require('./ai_native');
const monIntel = require('./monetization_intel');
const { canSendRealMail, shouldEchoCode } = require('./mail_guard');
const aiGrowth = require('./ai_growth');
const dataCoop = require('./data_coop');
const anticheat = require('./anticheat');
const catTax = require('./category_taxonomy'); // 品类枚举唯一事实源
const regAttrib = require('./reg_attrib');     // 注册来源归因（自有站点获客，2026-10-30）

// mount 时注入
let app, pool, clientIp, genAccountCode, isEmail, isDomain, normalizeDomain, ECHO_VERIFY_CODE, isTestAdUnit;
let maskContact, antiProbeOk, anticheatHint, reqDeviceId, reqOs, rate, publisherOrApiKey, pubMetaCache, _cfgMemo;

function mount(c) {
  app = c.app, pool = c.pool, clientIp = c.clientIp, genAccountCode = c.genAccountCode;
  isEmail = c.isEmail, isDomain = c.isDomain, normalizeDomain = c.normalizeDomain, ECHO_VERIFY_CODE = c.ECHO_VERIFY_CODE;
  isTestAdUnit = c.isTestAdUnit, maskContact = c.maskContact, antiProbeOk = c.antiProbeOk, anticheatHint = c.anticheatHint;
  reqDeviceId = c.reqDeviceId, reqOs = c.reqOs, rate = c.rate, publisherOrApiKey = c.publisherOrApiKey;
  pubMetaCache = c.pubMetaCache, _cfgMemo = c._cfgMemo;
// ===== 媒体方（供给）入驻 API =====
app.post('/api/publisher', async (req, res) => {
  const { name, contact, payout_rate, site_url, cat, geo, keywords, email, store_url } = req.body || {};
  // 域名归一化：https://dellai.xyz/ → dellai.xyz，保证与竞价日志、自检、报表口径一致
  const domain = normalizeDomain((req.body || {}).domain);
  if (!domain) return res.status(400).json({ error: 'domain required' });
  if (!isDomain(domain)) return res.status(400).json({ error: '域名不合法，请填写裸域名（如 dellai.xyz），不要带 http:// 或路径' });
  // 登录账号必须是邮箱（账号规范）：域名是"数据作用域"，不是登录名
  if (!email || !isEmail(email)) return res.status(400).json({ error: '媒体入驻需提供登录邮箱（email）；域名仅作数据作用域，不作登录名' });

  // 品类（P1）：媒体申报品类是竞价匹配的开关。允许老 API 调用不带（向后兼容），
  // 但传了就必须是已知枚举——否则自由文本（"工具" / "摄影"）写进 publishers.cat 后，
  // 计划侧任何非 all 品类都匹配不上，媒体只会看到 0 填充而不知道原因。
  let catNorm = '';
  if (cat != null && String(cat).trim() !== '') {
    const _c = catTax.normalizeCatList(cat);
    if (!_c.ok || _c.cats.indexOf('all') >= 0) {
      return res.status(400).json({
        error: 'cat 不合法：请填平台品类枚举' + (_c.invalid.length ? '（无法识别：' + _c.invalid.join('、') + '）' : '') +
          '；可选：' + catTax.WEB_CATEGORIES.concat(catTax.APP_CATEGORIES).join(' / '),
        code: 'INVALID_CATEGORY', invalid: _c.invalid,
        allowed: catTax.WEB_CATEGORIES.concat(catTax.APP_CATEGORIES),
      });
    }
    catNorm = _c.cats.join(',');
  }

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
    put('site_url', site_url); if (catNorm) put('cat', catNorm); put('geo', geo); put('keywords', keywords); put('store_url', store_url);
    if (set.length) { val.push(domain); await pool.query('UPDATE publishers SET ' + set.join(',') + ' WHERE domain=?', val); }
  } else {
    // 【P2 准入审核状态机】新入驻默认 pending（宽进：仍可接入与投放，但后台标注待审）；
    // 只有管理员显式 rejected 才停止售卖。存量媒体默认 approved，不受影响。
    await pool.query('INSERT INTO publishers (domain,name,contact,payout_rate,site_url,cat,geo,keywords,store_url,review_status) VALUES (?,?,?,?,?,?,?,?,?,?)',
      [domain, name || domain, contact || '', rate != null ? rate : 0.70, site_url || '', catNorm, geo || '', keywords || '', store_url || '', 'pending']);
  }
  const effRate = Number(rate != null ? rate : (exist && exist.payout_rate != null ? exist.payout_rate : 0.70));
  pubMetaCache.set(domain, {
    rate: effRate,
    cat: catNorm || (exist && exist.cat) || '',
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
      // 注册来源归因（2026-10-30）：首次触点由 track.js 随注册请求带上来
      try { regAttrib.apply(pool, 'username=? AND type=?', [email, 'publisher'], regAttrib.pick(req.body || {})); } catch (e) {}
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
      // 真实邮件通道（SMTP / SES）：配置了才走；模拟邮箱（@demo.dev 等）绝不真发（避免硬退信）
      if (canSendRealMail(email)) {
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
      code: shouldEchoCode(email) ? verifyCode : undefined,   // 生产真邮箱不回显；模拟邮箱回显（无法收信）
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
// ══════════════ R6（2026-10-26）域名 DNS TXT 自动验证 ══════════════
// 背景：域名归属此前只能靠人工审核确认。现在媒体在控制台生成一条 TXT 记录
//   `dellai-verify=<token>`（token = HMAC(域名, 服务端密钥) 截断，换 token = 重新验证），
// 平台实时 resolveTxt 校验，通过即 domain_verified=1——人工审核仍保留，但域名环节零等待。
const dnsPromises = require('dns').promises;
function domainVerifyToken(domain) {
  return crypto.createHmac('sha256', String(process.env.SESSION_SECRET || 'dellai-domain-verify'))
    .update('dellai-verify:' + String(domain || '').toLowerCase()).digest('hex').slice(0, 24);
}
// ── 媒体品类申报（2026-11-20 真实账户走查 P1）：注册后补改品类的唯一入口 ──
// 死链修复：register.html 与 ad_units.html 的提示都说「到账户与结算补改」，但该页
// 此前没有品类 UI、平台也没有更新端点——品类错填后只能靠运营改库。现在补齐：
// GET 返回当前品类 + 枚举选项（与注册页同一 catTax 事实源），PUT 校验后落库并留审计。
app.get('/api/publisher/cat', publisherOrApiKey, async (req, res) => {
  try {
    const scope = (req.account && req.account.t === 'publisher') ? req.account.s : String(req.query.publisher || '').trim();
    if (!scope) return res.status(400).json({ error: 'publisher 必填（登录或 X-Api-Key）' });
    const [[p]] = await pool.query('SELECT domain, cat FROM publishers WHERE domain=? LIMIT 1', [scope]);
    if (!p) return res.status(404).json({ error: 'publisher not found: ' + scope });
    const options = catTax.ALL_CATEGORIES.map(c => ({ value: c, label: (catTax.labelOf && catTax.labelOf(c)) || c }));
    return res.json({ ok: true, domain: p.domain, cat: String(p.cat || ''), options });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.put('/api/publisher/cat', publisherOrApiKey, async (req, res) => {
  try {
    const b = req.body || {};
    const scope = (req.account && req.account.t === 'publisher') ? req.account.s : String(b.publisher || '').trim();
    if (!scope) return res.status(400).json({ error: 'publisher 必填（登录或 X-Api-Key）' });
    const v = catTax.normalizeCatList(b.cat);
    if (!v.ok || v.cats.indexOf('all') >= 0) {
      return res.status(400).json({ error: 'cat 不合法：' + (v.invalid && v.invalid.length ? '无法识别 ' + v.invalid.join('、') : '不能选 all'),
        code: 'INVALID_CATEGORY', allowed: catTax.ALL_CATEGORIES });
    }
    await pool.query('UPDATE publishers SET cat=? WHERE domain=?', [v.cats.join(','), scope]);
    security.logAudit(req, 'publisher:cat_update', scope, v.cats.join(','));
    res.json({ ok: true, domain: scope, cat: v.cats.join(','), note: '约 3 秒内生效（竞价候选快照 TTL≈3s）；改品类只影响之后的匹配，已成交流水不受影响' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 生成/轮换验证记录（返回要配置的 TXT 值）
app.post('/api/publisher/domain-verify/init', publisherOrApiKey, async (req, res) => {
  try {
    const dom = (req.account && req.account.t === 'publisher') ? req.account.s : normalizeDomain((req.body || {}).domain);
    if (!dom) return res.status(400).json({ error: 'domain required' });
    const [[p]] = await pool.query('SELECT domain FROM publishers WHERE domain=?', [dom]);
    if (!p) return res.status(404).json({ error: 'publisher not found: ' + dom });
    const token = domainVerifyToken(dom);
    await pool.query('UPDATE publishers SET verify_token=?, domain_verified_at=0 WHERE domain=?', [token, dom]);
    await security.logAudit(req, 'publisher:domain_verify_init', dom, '');
    res.json({ ok: true, domain: dom, record: { name: dom, type: 'TXT', value: 'dellai-verify=' + token },
      hint: '在你的 DNS 服务商为根域添加这条 TXT 记录（主机记录 @），生效后点「验证」（DNS 生效可能需要几分钟到数小时）' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 实时校验：resolveTxt 找到 dellai-verify=<当前 token> → domain_verified=1
app.post('/api/publisher/domain-verify/check', publisherOrApiKey, async (req, res) => {
  try {
    const dom = (req.account && req.account.t === 'publisher') ? req.account.s : normalizeDomain((req.body || {}).domain);
    if (!dom) return res.status(400).json({ error: 'domain required' });
    const [[p]] = await pool.query('SELECT domain,verify_token,domain_verified FROM publishers WHERE domain=?', [dom]);
    if (!p) return res.status(404).json({ error: 'publisher not found: ' + dom });
    const token = p.verify_token || domainVerifyToken(dom);
    const expected = 'dellai-verify=' + token;
    let found = false, records = [];
    try {
      const [txt] = await dnsPromises.resolveTxt(dom);
      records = (txt || []).map(a => Array.isArray(a) ? a.join('') : String(a));
      found = records.indexOf(expected) >= 0;
    } catch (e) {
      return res.json({ ok: false, domain: dom, verified: false, reason: 'DNS_LOOKUP_FAILED', detail: e.code || e.message,
        hint: '域名暂时解析不到 TXT 记录（记录未配置或 DNS 未生效）', record: { name: dom, type: 'TXT', value: expected } });
    }
    if (found) {
      await pool.query('UPDATE publishers SET verify_token=?, domain_verified=1, domain_verified_at=? WHERE domain=?',
        [token, Date.now(), dom]);
      await security.logAudit(req, 'publisher:domain_verify_ok', dom, '');
    }
    res.json({ ok: true, domain: dom, verified: !!found || !!Number(p.domain_verified), matched: found,
      txt_records: records.map(r => r.length > 60 ? r.slice(0, 60) + '…' : r),
      record: { name: dom, type: 'TXT', value: expected },
      hint: found ? '域名验证通过' : '未找到匹配记录，请核对 DNS 配置或稍后重试（DNS 生效有延迟）' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 状态查询（boot/控制台用）
app.get('/api/publisher/domain-verify/status', publisherOrApiKey, async (req, res) => {
  try {
    const dom = (req.account && req.account.t === 'publisher') ? req.account.s : normalizeDomain(req.query.domain || '');
    if (!dom) return res.status(400).json({ error: 'domain required' });
    const [[p]] = await pool.query('SELECT domain,verify_token,domain_verified,domain_verified_at FROM publishers WHERE domain=?', [dom]);
    if (!p) return res.status(404).json({ error: 'publisher not found: ' + dom });
    const token = p.verify_token || domainVerifyToken(dom);
    res.json({ ok: true, domain: dom, verified: !!Number(p.domain_verified),
      verified_at: Number(p.domain_verified_at) || null,
      record: { name: dom, type: 'TXT', value: 'dellai-verify=' + token } });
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
  // 2026-10-27 review.html 媒体准入审核 tab 接线：补 review_status/review_note（additive，原调用方不受影响）
  try { const [rows] = await pool.query('SELECT domain,name,contact,payout_rate,site_url,cat,geo,keywords,status,review_status,review_note FROM publishers'); res.json(rows); }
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

}

module.exports = { mount };
