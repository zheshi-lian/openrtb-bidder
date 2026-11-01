/* verify_interactive_creative.js — 互动激励创意结构验收（2026-11-01）
 *
 * 背景：走查曾误判「转盘互动创意无法点击」。定位结论（对照实验三连）：
 *   ① 同一创意作为顶层页面在测试浏览器中点击/转动/解锁/postMessage 全链路正常；
 *   ② 把它装进 SDK 同款 sandbox srcdoc iframe 后，【合成坐标点击】进不去 iframe——
 *      无 sandbox、加 allow-same-origin 都一样，JS 直连 contentDocument 触发 click 则一切正常；
 *   ③ 结论：这是自动化浏览器（IAB）对 iframe 内合成输入的路由限制，不是生产 bug；
 *      真实用户的原生点击不受影响。**浏览器级验收必须用 JS 派发 click 或真机 Chrome，禁用坐标点击下结论。**
 *
 * 本脚本做浏览器无关的结构验收（可在 CI/发布后复跑）：
 *   1. wheel/idiom 两种素材 build 产物完整性（id 齐全、事件绑定在位、无 undefined 注入）
 *   2. 创意↔SDK 的 postMessage 契约（__rwDone / __lkClick）
 *   3. SDK overlay 的 sandbox 隔离声明（allow-scripts 且不给 same-origin）
 * 用法：node scripts/verify_interactive_creative.js
 */
const ri = require('../reward_interactive.js');
const fs = require('fs');
const path = require('path');

let fails = 0;
function check(name, cond, detail) {
  console.log((cond ? '  ✓ ' : '  ✗ ') + name + (cond ? '' : ' —— ' + (detail || '')));
  if (!cond) fails++;
}

const WHEEL_CONTENT = {
  kind: 'wheel', title: '转一转，先看你的命宫落在哪', cta: '排一次命盘', brand: '紫微斗数命盘',
  prize: '命盘与流年已解锁', landing: 'https://dellai.xyz/tool/ziwei.html',
  sectors: [
    { label: '事业', line: '本月官禄宫得力' }, { label: '财运', line: '财帛宫稳' },
    { label: '感情', line: '桃花平' }, { label: '健康', line: '注意作息' },
    { label: '学习', line: '利于系统学习' }, { label: '出行', line: '近途吉' },
  ],
};
const IDIOM_CONTENT = {
  kind: 'idiom', title: '答对三题，解锁今日牌阵', cta: '看完整牌阵', brand: 'AI 塔罗',
  prize: '三牌阵故事已解锁', landing: 'https://dellai.xyz/tool/tarot.html',
  rounds: [
    { q: '「塞翁失马」的下一句是？', options: ['焉知非福', '马到成功', '亡羊补牢'], answer: 0, reveal: '彩票式意外之财不可期' },
    { q: '「画蛇添足」多余的足是？', options: ['蛇本无足', '蛇有四足', '蛇有两足'], answer: 0, reveal: '过度优化伤素材' },
    { q: '「守株待兔」讽刺的是？', options: ['侥幸坐等', '勤奋耕作', '饲养兔子'], answer: 0, reveal: '冷启动要主动提价' },
  ],
};

console.log('=== 1. wheel 素材 build ===');
const w = ri.build(JSON.stringify(WHEEL_CONTENT));
check('build 成功', !!w);
if (w) {
  const h = w.html;
  check('无 undefined 注入', !h.includes('undefined'));
  ['id="wheel"', 'id="spin"', 'id="cta"', 'id="bar"', 'id="stage"', 'id="hint"', 'id="msg"'].forEach(id =>
    check('结构 ' + id, h.includes(id)));
  check('开始转动已绑定 click', h.includes('$("spin").addEventListener("click",spin)'));
  check('CTA 已绑定 click', h.includes('$("cta").addEventListener("click"'));
  check('完成信号 __rwDone 在位', h.includes('__rwDone:1'));
  check('点击桥 __lkClick 在位', h.includes('__lkClick:1'));
  check('postMessage 发送器在位', h.includes('window.parent.postMessage'));
  check('落地页白名单协议 https', w.landing.startsWith('https://'));
}

console.log('=== 2. idiom 素材 build ===');
const i2 = ri.build(JSON.stringify(IDIOM_CONTENT));
check('build 成功', !!i2);
if (i2) {
  const h = i2.html;
  check('无 undefined 注入', !h.includes('undefined'));
  check('选项渲染器在位', h.includes('box.appendChild(b)'));
  check('完成信号 __rwDone 在位', h.includes('__rwDone:1'));
}

console.log('=== 3. 非法素材拒绝（宁可不投，不投空承诺） ===');
check('缺落地页拒绝', ri.build(JSON.stringify(Object.assign({}, WHEEL_CONTENT, { landing: '' }))) === null);
check('sectors 不足 3 拒绝', ri.build(JSON.stringify(Object.assign({}, WHEEL_CONTENT, { sectors: WHEEL_CONTENT.sectors.slice(0, 2) }))) === null);
check('未知 kind 拒绝', ri.build(JSON.stringify({ kind: 'slot_machine', title: 'x', cta: 'y', landing: 'https://x.cn' })) === null);
check('坏 JSON 拒绝', ri.build('{bad json') === null);

console.log('=== 4. SDK overlay 契约（pub_sdk.js） ===');
const sdk = fs.readFileSync(path.join(__dirname, '..', 'public', 'pub_sdk.js'), 'utf8');
check('互动 overlay 存在 playInteractiveOverlay', sdk.includes('function playInteractiveOverlay'));
check('sandbox=allow-scripts（不给 same-origin）', /sandbox['"]?\s*[,)]?\s*['"]allow-scripts allow-forms allow-popups['"]/.test(sdk) && !sdk.includes("'allow-scripts allow-forms allow-popups allow-same-origin"));
check('SDK 消费 __rwDone', sdk.includes('__rwDone === 1'));
check('SDK 消费 __lkClick', sdk.includes('__lkClick === 1'));
check('完成走 settleReward 服务端裁决', /settleReward|\/ssp\/reward/.test(sdk));

console.log('=== 5. 浏览器级验收操作卡（人工/自动化按此执行） ===');
console.log(`
  ⚠ 合成坐标点击（cua.click / page.mouse.click）进不了 iframe——自动化验收用以下方式之一：
  A. JS 派发（同源 srcdoc 场景）：
     document.querySelector('iframe').contentDocument.getElementById('spin').click()
     断言：contentDocument.body.innerText 含「转到了」且 hint=已解锁
  B. 真机 Chrome 人工点击一次（互动创意改版后必做）
  已知限制：IAB/CDP 合成输入不路由进跨源 iframe，测出「点不动」先按本卡排除环境因素`);

console.log(fails === 0 ? '\nALL PASS' : '\nFAIL ' + fails);
process.exit(fails === 0 ? 0 : 1);
