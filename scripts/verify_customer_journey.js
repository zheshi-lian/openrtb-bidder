/* verify_customer_journey.js —— 客户上手旅程检查（P0 定义的可执行版）
 *
 * 为什么有这个脚本（2026-10-26）：
 *   过去 P0 的排序标准是"能不能演示"，于是形态、Agent、演示链路一路做完，而
 *   「密码找回没有页面」「提现不校验邮箱验证」「报表不说数据截至几点」这类
 *   "没人演示、但客户第一次上手 30 分钟内一定会撞到"的东西永远排在最后。
 *
 *   P0 的新定义 = **客户第一次上手 30 分钟内会撞到的东西**。
 *   本脚本把这条定义变成断言：每一步都必须有【可达入口】，缺一步就 FAIL。
 *
 * 只读：不打库、不登录、不发请求（静态检查，秒级，可进 CI）。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PUB = path.join(ROOT, 'public');
let pass = 0, fail = 0;

function has(f) { try { return fs.existsSync(path.join(PUB, f)); } catch (e) { return false; } }
function src(f) { try { return fs.readFileSync(path.join(PUB, f), 'utf8'); } catch (e) { return ''; } }
function ok(cond, msg) {
  if (cond) { pass++; console.log('  PASS ' + msg); }
  else { fail++; console.log('  FAIL ' + msg); }
}

console.log('═'.repeat(66));
console.log('客户上手旅程检查（P0 = 第一次上手 30 分钟内会撞到的）');
console.log('═'.repeat(66));

console.log('\n[广告主]');
console.log(' ① 注册');
ok(src('login.html').indexOf('/register.html') >= 0 && src('home.html').indexOf('/register.html') >= 0,
  '登录页与官网都有注册入口（新客户不能卡在第一步）');

console.log(' ② 邮箱验证');
ok(src('register.html').indexOf('/api/signup/verify-email') >= 0 || src('adv-account.html').indexOf('verify-email') >= 0,
  '注册/账户页有邮箱验证入口（验证是生产授权与提现的前置）');

console.log(' ③ 忘记密码（2026-10-26 修复：后端三端点+SMTP 早已就绪、前端 0 入口）');
ok(has('forgot.html'), '存在 /forgot.html 自助找回页');
ok(src('login.html').indexOf('/forgot.html') >= 0, '登录页「忘记密码」指向 /forgot.html');
ok(src('login.html').indexOf('暂无自助邮件找回') < 0, '登录页不再写"暂无自助邮件找回"（与事实不符的对外陈述）');

console.log(' ④ 真实扣费授权');
// 2026-10-27：旧的 /api/advertiser/producing/apply 已在孤儿分诊里下线，统一走 /api/campaign/authorize
ok(src('adv-account.html').indexOf('/api/campaign/authorize') >= 0 || src('adv-account.html').indexOf('applyProducing') >= 0,
  '账户页有生产授权自助开通入口（否则"写了生产却零扣费"）');
// 唯一自助路径 = 唯一资金闸门：邮箱验证必须是 blocking，否则这里就成了绕过验证开通真扣费的旁路
const envSrc = (function () { try { return fs.readFileSync(path.join(ROOT, 'routes_campaign_env.js'), 'utf8'); } catch (e) { return ''; } })();
ok(/email_verified[\s\S]{0,240}?blocking:\s*true/.test(envSrc),
  '生产授权把「邮箱已验证」设为 blocking（唯一自助路径，不能成为旁路）');

console.log(' ⑤ 充值');
ok(src('adv-account.html').indexOf('recharge') >= 0, '账户页有充值入口（扫码 / 线下转账）');

console.log(' ⑥ 素材');
ok(src('campaigns.html').indexOf('/adv-media.html') >= 0, '建计划页有去素材库的入口');
ok(src('adv-media.html').indexOf('/api/creatives/') >= 0 && src('adv-media.html').indexOf('diagCreative') >= 0,
  '素材库接了诊断（/api/creatives/:id/diagnosis 曾有端点无调用）');

console.log(' ⑦ 建计划与自查');
ok(src('campaigns.html').indexOf('/campaign/') >= 0 && src('campaigns.html').indexOf('diagnose') >= 0,
  '计划列表有「诊断」按钮（七道闸任一没过都表现为"没量"，必须可自查）');
ok(src('campaigns.html').indexOf('target_units') >= 0, '建计划页有单元定向（target_units 服务端早支持、曾无 UI）');

console.log(' ⑧ 报表');
ok(src('adv-report.html').indexOf('data_as_of') >= 0, '报表页显示数据截止时间（服务端给出，不是静态文案）');

console.log(' ⑨ 转化可归因（广告主看得到"生成成本"）');
ok(has('track.js') && src('track.js').indexOf('/api/track/conversion') >= 0, 'track.js 会把转化事件回传归因接口');
const toolRefs = fs.readdirSync(path.join(PUB, 'tool')).filter((f) => /\.html$/.test(f) && !/改前备份/.test(f))
  .filter((f) => src(path.join('tool', f)).indexOf('alTrack') >= 0).length;
ok(toolRefs >= 3, '免费工具页至少有 3 个接了 alTrack（当前 ' + toolRefs + ' 个）');
ok(src(path.join('astro', 'app.js')).indexOf('window.alTrack') >= 0, '星座站埋点走 alTrack（曾自建 track 导致转化不计）');

console.log('\n[开发者 / 媒体]');
console.log(' ⑩ 入驻与收款');
ok(src('publisher.html').length > 0, '存在开发者接入页 /publisher.html');
ok(src('pub-account.html').indexOf('payout') >= 0 || src('pub-account.html').indexOf('收款') >= 0,
  '账户与结算页有收款信息 / 提现入口（提现前必须能看到门槛与结算日）');

console.log(' ⑪ 接入 SDK');
ok(src('publisher.html').indexOf('createRewardedAd') >= 0 || src('publisher.html').indexOf('showRewarded') >= 0,
  '接入页给出指令式激励视频示例（对标 MAX 的 load/show）');
ok(src('pub_sdk.js').indexOf('createRewardedAd') >= 0, 'pub_sdk.js 提供指令式 API');

console.log(' ⑫ 上手引导');
ok(has('onboarding.js'), '存在上手引导（onboarding.js）');

console.log('\n' + '═'.repeat(66));
console.log('结果: %d PASS / %d FAIL', pass, fail);
console.log('═'.repeat(66));
if (fail) process.exit(1);
