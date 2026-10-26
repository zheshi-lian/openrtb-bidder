/* verify_contract_ssot.js —— 契约单点真源（SSOT）检测
 *
 * 背景（2026-10-26 走查）：转化事件名曾有三份互不相交的定义——
 *   event_dict.js（SDK 埋点侧）、growth_attrib.js（转化/ROAS 侧）、campaigns.html（前端手写）。
 * 结果不是报错，而是**静默错**：广告主选的事件落 tier='unmapped'，不计入 ROAS 分子，
 * 界面上永远显示"有转化、ROAS 为 0"，谁都查不出原因。
 * 这类缺陷比崩溃贵得多，所以必须有一条自动断言盯着"契约被复制"。
 *
 * 只读：不打库、不发请求、不写文件。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
let pass = 0, fail = 0;
function ok(cond, msg, extra) {
  if (cond) { pass++; console.log('  PASS ' + msg); }
  else { fail++; console.log('  FAIL ' + msg + (extra ? '  → ' + extra : '')); }
}
function warn(msg) { console.log('  WARN ' + msg); }
function read(f) { try { return fs.readFileSync(path.join(ROOT, f), 'utf8'); } catch (e) { return ''; } }
function defCount(re) {
  let n = 0;
  for (const f of fs.readdirSync(ROOT)) {
    if (!/\.js$/.test(f) || /改前备份|_backup/.test(f)) continue;
    const m = read(f).match(re);
    if (m) n += (m.length || 0);
  }
  return n;
}

console.log('═'.repeat(66));
console.log('契约单点真源检测（SSOT）');
console.log('═'.repeat(66));

// ── 1. 事件字典：两本字典必须对得上 ──────────────────────────────
console.log('\n[1] 事件字典');
let sdk = {}, attr = {};
try { sdk = require(path.join(ROOT, 'event_dict.js')); } catch (e) { sdk = {}; }
try { attr = require(path.join(ROOT, 'growth_attrib.js')); } catch (e) { attr = {}; }
const sdkDict = (sdk && sdk.EVENT_DICT) || {};
const attrEvents = (attr && attr.EVENT_DICT && attr.EVENT_DICT.events) || {};
ok(Object.keys(sdkDict).length > 0 && Object.keys(attrEvents).length > 0, '两本字典都能加载（event_dict.js / growth_attrib.js）');

// 埋点侧标 conversion 的事件，转化字典里必须有定义 —— 否则建计划页能选、却不计 ROAS
const sdkConv = Object.keys(sdkDict).filter((k) => sdkDict[k] && sdkDict[k].conversion);
const missingInAttr = sdkConv.filter((k) => !attrEvents[k]);
ok(missingInAttr.length === 0, 'SDK 侧标 conversion 的事件都已收录进转化字典', missingInAttr.join(','));

// 反向：转化字典标 conversion、但埋点侧不认识 —— 多为 App 订阅类（MMP 回传，不经网页 SDK），只提示
const attrConv = Object.keys(attrEvents).filter((k) => attrEvents[k] && attrEvents[k].conversion && k !== 'custom');
const unknownToSdk = attrConv.filter((k) => !sdkDict[k]);
if (unknownToSdk.length) warn('转化字典里有 ' + unknownToSdk.length + ' 个事件埋点侧不认识（App 订阅/MMP 回传类属正常）：' + unknownToSdk.join(','));

// ── 2. 前端不得再手写事件名列表 ──────────────────────────────────
console.log('\n[2] 建计划页事件选项');
const camp = read(path.join('public', 'campaigns.html'));
ok(camp.length > 0, 'campaigns.html 可读');
ok(!/const\s+(WEB|APP)_EVENTS\s*=/.test(camp), '建计划页不再手写 WEB_EVENTS / APP_EVENTS（曾与字典漂移）');
ok(camp.indexOf('/api/attrib/event-dict') >= 0, '建计划页从 /api/attrib/event-dict 拉字典（唯一真源）');

// ── 3. 受控词表 / 白名单只允许一处定义 ───────────────────────────
console.log('\n[3] 词表与白名单定义处唯一');
const mediumN = defCount(/const\s+MEDIUM_ENUM\s*=/g);
ok(mediumN === 1, 'MEDIUM_ENUM（UTM medium 受控词表）只定义 1 处', '实际 ' + mediumN + ' 处');
const fmtN = defCount(/const\s+AD_FORMATS\s*=/g);
ok(fmtN <= 1, 'AD_FORMATS（广告形态白名单）定义不超过 1 处（实际 ' + fmtN + ' 处）');

// ── 4. 金额两套口径的注释不能被"统一"掉 ──────────────────────────
console.log('\n[4] 金额口径纪律');
const sv = read('server.js');
ok(sv.indexOf('单次曝光 micros') >= 0 && sv.indexOf('CPM micros') >= 0,
  'server.js 仍保留"wire=CPM micros / 落库=单次 micros"两套口径说明（不能统一成一个，会破坏 OpenRTB 兼容）');

console.log('\n' + '═'.repeat(66));
console.log('结果: %d PASS / %d FAIL', pass, fail);
console.log('═'.repeat(66));
if (fail) process.exit(1);
