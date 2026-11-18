/**
 * 手机号注册 / 登录 / 短信验证码
 * ---------------------------------------------------------------
 * 对标口径：AppLovin / 汇量 / 巨量的国内侧都以手机号为主账号，邮箱为辅。
 *
 * 三条边界（不留假能力）：
 *   ① 手机号 + 密码登录/注册【零外部依赖，立即可用】——本轮重点；
 *   ② 短信验证码需要真实短信服务商（阿里云 / 腾讯云）密钥。
 *      未配置时 /api/env.sms_configured=false，前端【不渲染】"验证码登录"入口，
 *      而不是放一个按了没反应的按钮；
 *      演示 / 本地联调可显式开启 SMS_DEMO_MODE=1（生产还需 ALLOW_SMS_DEMO=1）：
 *      验证码不真实发送、在响应里回显并标注 demo_code，前端明确写"演示模式"；
 *   ③ 手机号只做格式与唯一性校验，不做运营商实名校验（那需要对接运营商二要素，
 *      没有资质就不声称"已实名"）。
 */
const crypto = require('crypto');

// 演示模式短信适配：只在显式 SMS_DEMO_MODE=1 且（非生产 或 显式 ALLOW_SMS_DEMO=1）时启用。
// 演示模式下【不真实发送短信】，验证码在 /api/sms/send 响应里以 demo_code 回显并标注；
// 一旦配置了真实服务商（阿里云/腾讯云），activeSms() 按声明顺序优先选真实网关，演示模式自动让位。
const SMS_DEMO = String(process.env.SMS_DEMO_MODE || '') === '1'
  && (process.env.NODE_ENV !== 'production' || String(process.env.ALLOW_SMS_DEMO || '') === '1');

// 短信服务商适配器：真发送，返回真实结果；未配置时返回明确错误，由上层转成"未开通"。
const smsAdapters = {
  // 阿里云 DysMS（REST v3，HMAC-SHA1 签名）
  aliyun: {
    configured() { return !!(process.env.SMS_ALIYUN_AK && process.env.SMS_ALIYUN_SK && process.env.SMS_ALIYUN_SIGN && process.env.SMS_ALIYUN_TEMPLATE); },
    async send(phone, code) {
      const ak = process.env.SMS_ALIYUN_AK, sk = process.env.SMS_ALIYUN_SK;
      const params = {
        AccessKeyId: ak, Action: 'SendSms', Format: 'JSON', Version: '2017-05-25',
        SignatureMethod: 'HMAC-SHA1', SignatureNonce: crypto.randomBytes(8).toString('hex'),
        SignatureVersion: '1.0', Timestamp: new Date().toISOString().slice(0, 19) + 'Z',
        PhoneNumbers: phone, SignName: process.env.SMS_ALIYUN_SIGN, TemplateCode: process.env.SMS_ALIYUN_TEMPLATE,
        TemplateParam: JSON.stringify({ code }),
      };
      const qs = Object.keys(params).sort().map(k => encodeURIComponent(k) + '=' + encodeURIComponent(params[k])).join('&');
      const stringToSign = 'GET&%2F&' + encodeURIComponent(qs);
      const sign = crypto.createHmac('sha1', sk + '&').update(stringToSign).digest('base64');
      const url = 'https://dysmsapi.aliyuncs.com/?' + qs + '&Signature=' + encodeURIComponent(sign);
      const r = await fetch(url);
      const j = await r.json().catch(() => ({}));
      if (j && j.Code === 'OK') return { ok: true };
      return { ok: false, error: (j && (j.Message || j.Code)) || ('HTTP ' + r.status) };
    },
  },
  // 腾讯云短信（TC3-HMAC-SHA256）
  tencent: {
    configured() { return !!(process.env.SMS_TENCENT_SECRET_ID && process.env.SMS_TENCENT_SECRET_KEY && process.env.SMS_TENCENT_SDK_APP_ID && process.env.SMS_TENCENT_SIGN && process.env.SMS_TENCENT_TEMPLATE); },
    async send(phone, code) {
      const sid = process.env.SMS_TENCENT_SECRET_ID, sk = process.env.SMS_TENCENT_SECRET_KEY;
      const host = 'sms.tencentcloudapi.com', service = 'sms', action = 'SendSms', version = '2021-01-20';
      const ts = Math.floor(Date.now() / 1000);
      const date = new Date(ts * 1000).toISOString().slice(0, 10);
      const payload = JSON.stringify({
        PhoneNumberSet: ['+86' + phone], SmsSdkAppId: process.env.SMS_TENCENT_SDK_APP_ID,
        SignName: process.env.SMS_TENCENT_SIGN, TemplateId: process.env.SMS_TENCENT_TEMPLATE,
        TemplateParamSet: [code],
      });
      const creq = 'content-type:application/json; charset=utf-8\nhost:' + host + '\n\n' + payload;
      const hashed = crypto.createHash('sha256').update(creq).digest('hex');
      const creq2 = 'content-type;host\n' + hashed;
      const scope = date + '/' + service + '/tc3_request';
      const sts = 'TC3-HMAC-SHA256\n' + ts + '\n' + scope + '\n' + crypto.createHash('sha256').update(creq2).digest('hex');
      const key = crypto.createHmac('sha256', 'TC3' + sk).update(date).digest();
      const k2 = crypto.createHmac('sha256', key).update(service).digest();
      const k3 = crypto.createHmac('sha256', k2).update('tc3_request').digest();
      const sig = crypto.createHmac('sha256', k3).update(sts).digest('hex');
      const r = await fetch('https://' + host + '/', {
        method: 'POST',
        headers: {
          'content-type': 'application/json; charset=utf-8', host,
          authorization: 'TC3-HMAC-SHA256 Credential=' + sid + '/' + scope + ', SignedHeaders=content-type;host, Signature=' + sig,
          'x-tc-action': action.toLowerCase(), 'x-tc-version': version, 'x-tc-timestamp': String(ts),
        },
        body: payload,
      });
      const j = await r.json().catch(() => ({}));
      const err = j && j.Response && j.Response.Error;
      if (!err) return { ok: true };
      return { ok: false, error: err.Code + ' ' + err.Message };
    },
  },
  // 演示 / 本地联调：不接网关，验证码在响应中回显。绝不能谎称"已发送短信"。
  demo: {
    configured() { return SMS_DEMO; },
    async send(phone, code) { return { ok: true, demo: true, demo_code: code }; },
  },
};
function activeSms() {
  for (const k of Object.keys(smsAdapters)) if (smsAdapters[k].configured()) return { key: k, adapter: smsAdapters[k] };
  return null;
}
// /api/env 的短信能力位只从这里取，杜绝两处环境变量判断漂移。
function smsStatus() {
  const a = activeSms();
  return { configured: !!a, provider: a ? a.key : '', demo: !!(a && a.key === 'demo') };
}

const PHONE_RE = /^1[3-9]\d{9}$/;

module.exports = function register(ctx) {
  const { app, pool, security, cache } = ctx || {};
  if (!app || !pool || !security) throw new Error('[routes_phone_auth] missing ctx');

  (async () => {
    await pool.query(`ALTER TABLE accounts ADD COLUMN phone VARCHAR(20) DEFAULT ''`).catch(() => {});
    await pool.query(`ALTER TABLE accounts ADD COLUMN phone_verified TINYINT DEFAULT 0`).catch(() => {});
    await pool.query(`ALTER TABLE accounts ADD COLUMN phone_code VARCHAR(16) DEFAULT ''`).catch(() => {});
    await pool.query(`ALTER TABLE accounts ADD COLUMN phone_code_expires BIGINT DEFAULT 0`).catch(() => {});
    await pool.query(`CREATE TABLE IF NOT EXISTS sms_code (
      id BIGINT AUTO_INCREMENT PRIMARY KEY, phone VARCHAR(20) NOT NULL, code VARCHAR(8) NOT NULL,
      purpose VARCHAR(16) DEFAULT 'login', tries INT DEFAULT 0, used TINYINT DEFAULT 0,
      ip VARCHAR(64) DEFAULT '', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      expires_at BIGINT NOT NULL, INDEX idx_phone (phone, purpose))`).catch(() => {});
  })();

  // 短信能力探测（前端据此决定是否显示"验证码登录"入口——没配就绝不显示）
  app.get('/api/sms/status', (req, res) => {
    const s = smsStatus();
    res.json({ ok: true, configured: s.configured, provider: s.provider, demo: s.demo, phone_login: s.configured });
  });

  // 发送验证码：真发送。频率限制按手机号 60s、按 IP 20/分钟。
  app.post('/api/sms/send', async (req, res) => {
    const b = req.body || {};
    const phone = String(b.phone || '').replace(/\s|-/g, '');
    const purpose = ['login', 'register', 'reset'].indexOf(String(b.purpose || 'login')) >= 0 ? String(b.purpose || 'login') : 'login';
    const ip = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim();
    if (!PHONE_RE.test(phone)) return res.status(400).json({ error: '请填写正确的 11 位手机号' });
    const a = activeSms();
    if (!a) return res.status(503).json({ error: '短信服务未配置，暂不支持验证码登录/注册', code: 'SMS_NOT_CONFIGURED' });
    try {
      const cdKey = 'sms:cd:' + phone;
      if (await cache.get(cdKey).catch(() => null)) return res.status(429).json({ error: '发送过于频繁，请 60 秒后再试' });
      const ipKey = 'sms:ip:' + ip;
      const ipN = Number(await cache.get(ipKey).catch(() => 0)) || 0;
      if (ipN >= 20) return res.status(429).json({ error: '当前网络发送过于频繁，请稍后再试' });
      const code = String(crypto.randomInt(100000, 999999));
      const r = await a.adapter.send(phone, code);
      if (!r.ok) {
        await security.logAudit(req, 'sms:send_fail', phone, purpose + ' ' + (r.error || ''));
        return res.status(502).json({ error: '短信发送失败：' + (r.error || '服务商返回异常') });
      }
      await pool.query('INSERT INTO sms_code (phone,code,purpose,ip,expires_at) VALUES (?,?,?,?,?)',
        [phone, code, purpose, ip.slice(0, 64), Date.now() + 5 * 60 * 1000]);
      await cache.set(cdKey, 1, 60000).catch(() => {});
      await cache.set(ipKey, ipN + 1, 60000).catch(() => {});
      await security.logAudit(req, 'sms:send', phone, purpose + (a.key === 'demo' ? ' [DEMO-code-echoed]' : ''));
      res.json({ ok: true, expires_in: 300, provider: a.key,
        ...(r.demo_code ? { demo_code: r.demo_code,
          note: '演示短信模式：验证码未真实发送，请直接用下方验证码登录；生产需配置真实短信服务商' } : {}) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 校验验证码：通过后返回一次性 token（注册/登录/改绑都用它，避免把"验证过"和"操作"耦死）
  app.post('/api/sms/verify', async (req, res) => {
    const b = req.body || {};
    const phone = String(b.phone || '').replace(/\s|-/g, '');
    const code = String(b.code || '').trim();
    const purpose = ['login', 'register', 'reset'].indexOf(String(b.purpose || 'login')) >= 0 ? String(b.purpose || 'login') : 'login';
    if (!PHONE_RE.test(phone) || !/^\d{6}$/.test(code)) return res.status(400).json({ error: '手机号或验证码格式不正确' });
    try {
      const [[row]] = await pool.query('SELECT id,code,expires_at,tries FROM sms_code WHERE phone=? AND purpose=? AND used=0 ORDER BY id DESC LIMIT 1', [phone, purpose]).catch(() => [[]]);
      if (!row) return res.status(400).json({ error: '请先获取验证码' });
      if (Date.now() > Number(row.expires_at)) return res.status(400).json({ error: '验证码已过期，请重新获取' });
      if (Number(row.tries) >= 5) return res.status(429).json({ error: '尝试次数过多，请重新获取验证码' });
      if (String(row.code) !== code) {
        await pool.query('UPDATE sms_code SET tries=tries+1 WHERE id=?', [row.id]);
        return res.status(400).json({ error: '验证码不正确' });
      }
      await pool.query('UPDATE sms_code SET used=1 WHERE id=?', [row.id]);
      const token = 'pvt_' + crypto.randomBytes(16).toString('hex');
      await cache.set('pvt:' + token, phone + '|' + purpose, 600).catch(() => {});
      await security.logAudit(req, 'sms:verify', phone, purpose);
      res.json({ ok: true, verify_token: token, expires_in: 600 });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 短信验证码登录：凭"已验证的一次性令牌"换会话令牌（与账号密码登录同权）
  app.post('/api/account/login/sms', async (req, res) => {
    const b = req.body || {};
    const phone = String(b.phone || '').replace(/\s|-/g, '');
    const token = String(b.verify_token || '').trim();
    const type = String(b.type || 'advertiser').toLowerCase() === 'publisher' ? 'publisher' : 'advertiser';
    if (!PHONE_RE.test(phone) || !token) return res.status(400).json({ error: 'phone,verify_token required' });
    try {
      const v = await cache.get('pvt:' + token).catch(() => null);
      if (!v || String(v) !== phone + '|login') return res.status(401).json({ error: '验证已过期，请重新获取验证码' });
      await cache.del('pvt:' + token).catch(() => {});   // 一次性
      const [[a]] = await pool.query('SELECT * FROM accounts WHERE phone=? AND type=? LIMIT 1', [phone, type]).catch(() => [[]]);
      if (!a || a.status !== 1) return res.status(404).json({ error: '该手机号尚未注册' + (type === 'advertiser' ? '广告主' : '开发者') + '账号', code: 'PHONE_NOT_REGISTERED' });
      if (a.invite_status === 'disabled') return res.status(403).json({ error: '该账号已被停用' });
      if (a.invite_status === 'invited') return res.status(403).json({ error: '账号尚未激活，请先通过邀请链接设置密码' });
      await pool.query('UPDATE accounts SET phone_verified=1 WHERE id=?', [a.id]).catch(() => {});
      const tok = security.issueToken({ username: a.username, type: a.type, scope: a.scope });
      if (ctx.acctSec) await ctx.acctSec.recordSession(a.username, a.type, tok, req).catch(() => {});
      await security.logAudit(req, 'LOGIN_SMS', a.username, 'phone=' + phone);
      res.json({ ok: true, token: tok, type: a.type, scope: a.scope, username: a.username, display: a.display, account_code: a.account_code });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  return { PHONE_RE, smsAdapters, smsStatus };
};
module.exports.smsStatus = smsStatus;
