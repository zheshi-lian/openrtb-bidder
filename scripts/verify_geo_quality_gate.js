#!/usr/bin/env node
/** GEO 健康分排序灰度闸门回归：纯函数，不打库不联网。 */
'use strict';
const gate = require(require('path').resolve(__dirname, '..', 'geo_quality_gate'));
let pass = 0, fail = 0;
function ok(n, c, d) { if (c) { pass++; console.log('  [PASS] ' + n); } else { fail++; console.log('  [FAIL] ' + n + (d ? ' | ' + d : '')); } }

const OFF = {};
const ON = { GEO_QUALITY_GRAY: '1', GEO_QUALITY_DOMAINS: 'dellai.xyz, AIWriter.DEMO.APP' };

ok('默认关闭', gate.enabled(OFF) === false);
ok('默认不命中', gate.applies(OFF, 'dellai.xyz') === false);
ok('开关=1 才启用', gate.enabled(ON) === true);
ok('域名命中（大小写不敏感）', gate.applies(ON, 'DELLAI.XYZ') === true);
ok('第二域名命中', gate.applies(ON, 'aiwriter.demo.app') === true);
ok('www 前缀归一后命中', gate.applies(ON, 'www.dellai.xyz') === true);
ok('未列名域名不命中', gate.applies(ON, 'evil.com') === false);
ok('空 publisher 不命中', gate.applies(ON, '') === false);
ok('未列域名的请求仍走影子', gate.applies(ON, 'other.demo.app') === false);
ok('describe 输出域名与纪律', gate.describe(ON).domains.length === 2 && /不绕过/.test(gate.describe(ON).note));

console.log('\n==== ' + pass + ' PASS / ' + fail + ' FAIL ====');
process.exit(fail ? 1 : 0);
