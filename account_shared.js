/* account_shared.js —— 账号域共享纯工具，2026-10-25 从 server.js 拆出
 * 纯函数（无 app/pool 依赖）：server.js 解构后按原名注入 sspMod/publisherMod/demoMod/oidc，
 * routes_account_auth 直接 require 本模块，三处同一实例。 */
'use strict';
const crypto = require('crypto');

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

// 是否允许把邮箱验证码【明文回显】在接口响应里。
// 生产一律禁止：一旦回显，任何人都能自助"验证"任意邮箱再解锁充值/敏感操作，邮箱验证形同虚设。
// 本地/演示需要时显式 ALLOW_VERIFY_CODE_ECHO=1 打开。根治做法是配置 SMTP_HOST/SMTP_USER 走真实邮件。
const ECHO_VERIFY_CODE = process.env.NODE_ENV !== 'production' || process.env.ALLOW_VERIFY_CODE_ECHO === '1';

module.exports = { _CODE_ALPHABET, ROLE_CN, genAccountCode, isEmail, isDomain, isPhone,
  normalizeDomain, inferOsFromUa, normalizeDeviceHints, versionLt, ECHO_VERIFY_CODE };
