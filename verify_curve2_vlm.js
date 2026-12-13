// verify_curve2_vlm.js —— 第二曲线 · AI 视觉复核员回归（routes_curve2_vlm.js）
//
// 用法：
//   node verify_curve2_vlm.js                  默认：纯函数单测 + 链路回归。
//                                              链路用【假模型】跑在一个隔离的 express 应用上（不占端口、不触网），
//                                              事件/台账写进演示库的自造门店，跑完自行清理。
//   node verify_curve2_vlm.js --live <图片>    实弹：不注入假模型，按 .env 的 VLM_* 配置调用【真实视觉模型】，
//                                              用你给的照片现场判一次。需要先把 VLM_MODEL 写进 .env。
//
// 为什么默认用假模型：这条脚本要验的是"判定怎么变成账"——违规才生成事件、未见违规/不确定不生成、
//   解析失败重试一次、连续失败熔断、单 IP 限额、日上限、口令、未配置时绝不把图片塞给模型。
//   这些分支靠真实模型的输出是稳定复现不出来的（你没法命令模型连续三次返回坏 JSON）。
//   假模型验证的是我们自己的代码；模型本身靠不靠谱，由 --live 回答。
//
// 为什么 --live 要连判两次（你的照片 + 一张纯白图）：2026-12-13 实测，现有文本端点收到图片字段时
//   不报错、只是静默丢图（HTTP 200 + 模型答"请提供图片"）。如果只看"接口通了"，会把一个瞎子当成眼睛。
//   两次判定的"画面描述"完全相同 = 模型根本没看到图，脚本直接判失败。
//
// 本脚本自己加载 .env、自己起一次性应用，不依赖线上 8080 是否重启；不打印任何 key。
'use strict';
const fs = require('fs');
const path = require('path');
require(path.join(__dirname, 'llm'));                       // 自带 .env 加载
const express = require('express');
const vlm = require('./routes_curve2_vlm');
const smbEvent = require('./smb_event');
const I = vlm._internals;

const LIVE_AT = process.argv.indexOf('--live');
const LIVE = LIVE_AT > 0;
const IMAGE = LIVE ? process.argv[LIVE_AT + 1] : null;

let pass = 0, fail = 0;
const fails = [];
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; fails.push(name); console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra).slice(0, 300) : '')); }
}
const localNow = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace('T', ' ');

// ── 假模型：按队列给出"模型输出"，驱动服务端的每一个分支 ───────────────────
const queue = [];
const seen = [];
const fakeTransport = async (args) => {
  seen.push({ question: args.question, hasImage: /^data:image\//.test(args.imageDataUri), model: args.cfg.model });
  const next = queue.length ? queue.shift() : { verdict: 'uncertain', confidence: 0.3, observed: '（队列已空）' };
  if (next.__throw) throw new Error(next.__throw);
  if (next.__raw !== undefined) return { content: next.__raw, ms: 5, usage: { prompt_tokens: 320, completion_tokens: 90 } };
  return { content: JSON.stringify(next), ms: 5, usage: { prompt_tokens: 320, completion_tokens: 90 } };
};
const IMG = 'data:image/jpeg;base64,' + Buffer.alloc(4000, 7).toString('base64');
const PASS = { verdict: 'pass', confidence: 0.95, observed: '未见违规', evidence: '', tags: [], suggestion: '无需处置' };
const BAD = { verdict: 'violation', confidence: 0.93, observed: '1 人未戴安全帽', evidence: '头部无安全帽', tags: ['安全帽'], suggestion: '请其佩戴' };

function unit() {
  console.log('== 模型输出解析：拿不到合法 JSON 就当没结果，不编造 ==');
  ok('带代码块的 JSON', (I.parseVerdict('```json\n{"verdict":"violation","confidence":0.91}\n```') || {}).verdict === 'violation');
  ok('前后有废话的 JSON', (I.parseVerdict('好的，结果如下：{"verdict":"pass","confidence":0.8} 以上。') || {}).verdict === 'pass');
  ok('全角引号 + 尾逗号容错', (I.parseVerdict('{“verdict”:“pass”,“confidence”:0.7,}') || {}).verdict === 'pass');
  ok('纯文字 / 空 / null → null', I.parseVerdict('这张图里有人。') === null && I.parseVerdict('') === null && I.parseVerdict(null) === null);
  ok('只有左括号的残片 → null', I.parseVerdict('{"verdict":"pass"') === null);

  console.log('== 判定归一化：置信度这一刀在服务器，不靠模型自觉 ==');
  const n1 = I.normalize({ verdict: 'violation', confidence: 0.42, observed: 'o', evidence: 'e', tags: ['a', '', 'b'], suggestion: 's' });
  ok('置信度 0.42 的违规 → 降级为不确定', n1.verdict === 'uncertain' && n1.downgraded === true && n1.confidence === 0.42);
  ok('空标签被过滤', n1.tags.length === 2);
  const n2 = I.normalize({ verdict: 'VIOLATION ', confidence: '85' });
  ok('大小写/空白容错 + 百分制 85 → 0.85', n2.verdict === 'violation' && n2.confidence === 0.85 && n2.downgraded === false);
  ok('非法 verdict → uncertain（不默认放行）', I.normalize({ verdict: 'safe', confidence: 0.99 }).verdict === 'uncertain');
  ok('缺置信度 → 0 → 不确定', I.normalize({ verdict: 'pass' }).verdict === 'uncertain' && I.normalize({ verdict: 'pass' }).confidence === 0);
  ok('非对象输入 → uncertain', I.normalize(null).verdict === 'uncertain' && I.normalize('x').verdict === 'uncertain');
  ok('超长文本截断到 80', I.normalize({ verdict: 'pass', confidence: 1, observed: '长'.repeat(200) }).observed.length === 80);
  ok('门槛边界：恰好 0.60 放行', I.normalize({ verdict: 'pass', confidence: 0.6 }).verdict === 'pass');
  ok('门槛之下 0.59 拦下', I.normalize({ verdict: 'pass', confidence: 0.59 }).verdict === 'uncertain');
  ok('标签最多 6 个', I.normalize({ verdict: 'pass', confidence: 1, tags: ['1', '2', '3', '4', '5', '6', '7', '8'] }).tags.length === 6);

  console.log('== 配置解析：没有显式的视觉模型就是没配置 ==');
  const save = { m: process.env.VLM_MODEL, b: process.env.VLM_BASE_URL, k: process.env.VLM_API_KEY, x: process.env.VLM_EXTRA_BODY_JSON, c: process.env.VLM_DEMO_CODE };
  const restore = (k, v) => { if (v === undefined) delete process.env[k]; else process.env[k] = v; };
  try {
    delete process.env.VLM_MODEL;
    const c0 = I.cfg();
    ok('未配 VLM_MODEL → 未配置（文本模型在也不算）', c0.configured === false && c0.model === '');
    // 真配过 VLM_* 后，这几个变量会一直在；要测「只配 VLM_MODEL」必须先清掉，
    // 否则断言的是「同时配了独立端点」的分支（2026-12-13 配百炼视觉时暴露）。
    delete process.env.VLM_BASE_URL; delete process.env.VLM_API_KEY; delete process.env.VLM_EXTRA_BODY_JSON;
    process.env.VLM_MODEL = 'test-vl';
    const c1 = I.cfg();
    ok('只配 VLM_MODEL → 沿用文本端点与 key', c1.configured === true && c1.model === 'test-vl' && c1.base === String(process.env.LLM_BASE_URL || '').replace(/\/$/, '') && c1.key === process.env.LLM_API_KEY);
    process.env.VLM_BASE_URL = 'https://example.invalid/v4/'; process.env.VLM_API_KEY = 'k'; process.env.VLM_EXTRA_BODY_JSON = '';
    const c2 = I.cfg();
    ok('换端点 → 去尾斜杠 + 不继承文本端点的私有补丁', c2.base === 'https://example.invalid/v4' && c2.extraBody === null && c2.key === 'k');
    process.env.VLM_EXTRA_BODY_JSON = '{bad json';
    ok('私有补丁非法 JSON → 忽略不崩', I.cfg().extraBody === null);
  } finally { restore('VLM_MODEL', save.m); restore('VLM_BASE_URL', save.b); restore('VLM_API_KEY', save.k); restore('VLM_EXTRA_BODY_JSON', save.x); restore('VLM_DEMO_CODE', save.c); }

  console.log('== 输入校验：不收外链、不收 SVG、不收超大图 ==');
  const imgOk = I.checkImage(IMG);
  ok('合法 JPEG data URI（体积估算误差 ≤2 字节）', !imgOk.error && Math.abs(imgOk.bytes - 4000) <= 2 && /^[0-9a-f]{16}$/.test(imgOk.sha));
  ok('外链 URL 拒绝', I.checkImage('https://x/y.jpg').error === 'VLM_IMAGE_INVALID');
  ok('非图片 MIME 拒绝', I.checkImage('data:text/html;base64,AAAA').error === 'VLM_IMAGE_INVALID');
  ok('SVG 拒绝（可内嵌脚本）', I.checkImage('data:image/svg+xml;base64,' + Buffer.alloc(2000).toString('base64')).error === 'VLM_IMAGE_INVALID');
  ok('超大图拒绝', I.checkImage('data:image/png;base64,' + Buffer.alloc(3 * 1024 * 1024).toString('base64')).error === 'VLM_IMAGE_TOO_LARGE');
  ok('过小的空图拒绝', I.checkImage('data:image/png;base64,iVBORw0KGgo=').error === 'VLM_IMAGE_TOO_SMALL');
  ok('规则文本去换行并限 60 字', I.sanitizeQuestion('有人\n没戴\t安全帽') === '有人 没戴 安全帽' && I.sanitizeQuestion('长'.repeat(100)).length === 60);
  ok('长尾规则 8 条 + 传统对照 7 条 = 15 条，id 不重复', I.LONGTAIL.length === 8 && I.CLASSIC.length === 7 && I.RULES.length === 15 && new Set(I.RULES.map(r => r.id)).size === 15);
  ok('每条规则的事件类型与场景包都真实存在', I.RULES.every(r => !!smbEvent.EVENT_TYPES[r.event_type] && smbEvent.PACKS.some(p => p.code === r.pack)));
  ok('长尾 8 条覆盖全部 4 个场景，每条都写明了传统结构化难在哪', I.SCENES.length === 4 && I.SCENES.every(s => I.LONGTAIL.some(r => r.pack === s.code)) && I.LONGTAIL.every(r => I.SCENES.some(s => s.code === r.pack) && r.tail.length > 10));
  ok('长尾规则走通用事件类型 vlm_rule；传统对照组保留各自专用类型', I.LONGTAIL.every(r => r.event_type === 'vlm_rule') && I.CLASSIC.filter(r => r.event_type !== 'vlm_rule').length === 6);
  ok('标签层 facts：去空、去空白、每项截 16 字、最多 8 项', JSON.stringify(I.normalize({ verdict: 'pass', confidence: 1, facts: [' 穿蓝工装的人 ', '', 'x'.repeat(30), 1, 2, 3, 4, 5, 6, 7] }).facts) === JSON.stringify(['穿蓝工装的人', 'x'.repeat(16), '1', '2', '3', '4', '5', '6']));
  ok('模型没给 facts 也不出错（空数组）', Array.isArray(I.normalize({ verdict: 'pass', confidence: 1 }).facts) && I.normalize({ verdict: 'pass', confidence: 1 }).facts.length === 0);
  ok('系统提示要求依据写关系或状态，不能只重复目标', /关系或状态/.test(I.SYS));
  const body = I.buildBody(I.cfg(), '规则X', IMG);
  ok('请求体：图片在 user 消息、规则与 system 分离', body.messages[1].content[1].image_url.url === IMG && body.messages[0].role === 'system');
  ok('系统提示要求不确定时不猜测', /uncertain/.test(I.SYS) && /绝不猜测/.test(I.SYS));
}

async function chain() {
  const mysql = require('mysql2/promise');
  const pool = mysql.createPool({
    host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'test', password: process.env.DB_PASSWORD || 'test@fftime',
    database: process.env.DB_NAME || 'zhuque', connectionLimit: 3, charset: 'utf8mb4',
  });
  smbEvent.attachPool(pool);
  const app = express();
  app.use(express.json({ limit: '10mb' }));                       // 与 server.js 同一上限
  vlm.register({ app, pool, transport: fakeTransport });          // 只有这里才注入假模型
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = 'http://127.0.0.1:' + srv.address().port;
  const post = async (body) => {
    const r = await fetch(base + '/api/curve2/vlm/review', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, j: await r.json() };
  };
  const STORE = 'zz-vlm-verify-' + Date.now();
  const ref = smbEvent.customerRef(STORE);
  const ledgerFrom = localNow();
  const save = { m: process.env.VLM_MODEL, cap: process.env.VLM_DAILY_CAP, code: process.env.VLM_DEMO_CODE, min: I.L.ipPerMin, day: I.L.ipPerDay };
  // 同一进程连发几十次：先把单 IP 限额放到不干扰，限额分支单独用小数值验证
  I.L.ipPerMin = 1e9; I.L.ipPerDay = 1e9; I.resetState();
  try {
    console.log('== 未配置视觉模型：宁可不开，也不把图片塞给文本模型 ==');
    delete process.env.VLM_MODEL;
    const st = await (await fetch(base + '/api/curve2/vlm/status')).json();
    ok('status 报未配置，且不泄露端点与 key', st.ok === true && st.configured === false && !JSON.stringify(st).includes('http') && !JSON.stringify(st).includes(process.env.LLM_API_KEY || '\u0000'));
    let r = await post({ rule: 'helmet', store: STORE, image: IMG });
    ok('复核返回 503 + 明确原因', r.status === 503 && r.j.reason === 'VLM_NOT_CONFIGURED');
    ok('传输层零调用（图片没有被发出去）', seen.length === 0);

    console.log('== 入参校验：不合法的请求不打模型、不占额度 ==');
    process.env.VLM_MODEL = 'verify-vl';
    const before = seen.length;
    r = await post({ rule: 'helmet', store: STORE, image: 'https://evil.example/x.jpg' });
    ok('外链图片 → 400', r.status === 400 && r.j.reason === 'VLM_IMAGE_INVALID');
    r = await post({ rule: 'nope', store: STORE, image: IMG });
    ok('未知规则 → 400', r.status === 400 && r.j.reason === 'VLM_RULE_UNKNOWN');
    r = await post({ rule: 'custom', custom: ' ', store: STORE, image: IMG });
    ok('自定义规则为空 → 400', r.status === 400 && r.j.reason === 'VLM_RULE_REQUIRED');
    r = await post({ rule: 'helmet', store: '', image: IMG });
    ok('门店为空 → 400', r.status === 400 && r.j.reason === 'VLM_STORE_REQUIRED');
    r = await post({ rule: 'helmet', store: STORE, image: 'data:image/png;base64,' + Buffer.alloc(3 * 1024 * 1024).toString('base64') });
    ok('超大图 → 400', r.status === 400 && r.j.reason === 'VLM_IMAGE_TOO_LARGE');
    ok('以上都没有打到模型', seen.length === before);

    console.log('== 判定 → 事件 → 台账 ==');
    queue.push(BAD);
    r = await post({ rule: 'helmet', store: STORE, image: IMG });
    ok('违规 → 200 violation + 生成事件', r.status === 200 && r.j.verdict === 'violation' && !!(r.j.event && r.j.event.id > 0), r.j.event);
    ok('事件类型 / 场景包 / 规则回显正确', !!r.j.event && r.j.event.event_type === 'helmet_missing' && r.j.rule.pack === 'factory_safety' && r.j.rule.question.length > 4);
    ok('响应不含 key、不含图片数据', !JSON.stringify(r.j).includes(process.env.LLM_API_KEY || '\u0000') && !JSON.stringify(r.j).includes('base64'));
    ok('明确声明原图未留存', r.j.image.stored === false && /^[0-9a-f]{16}$/.test(r.j.image.sha));
    ok('模型收到的确实是图片 + 规则', seen.length > before && seen[seen.length - 1].hasImage === true && seen[seen.length - 1].question.length > 4);
    const [evRows] = await pool.query('SELECT * FROM smb_event WHERE id=?', [r.j.event.id]);
    const ev = evRows[0] || {};
    ok('库里的事件：有效、AI 已分析、live:// 引用、体积为真实图片体积、camera 标明实拍', Number(ev.valid) === 1 && Number(ev.ai_analyzed) === 1 && String(ev.evidence_ref).indexOf('live://') === 0 && Number(ev.size_kb) === 4 && String(ev.camera).indexOf('实拍') === 0,
      { valid: ev.valid, ai: ev.ai_analyzed, ref: ev.evidence_ref, kb: ev.size_kb, cam: ev.camera });
    const [tz] = await pool.query('SELECT TIMESTAMPDIFF(SECOND, occurred_at, NOW()) drift FROM smb_event WHERE id=?', [r.j.event.id]);
    ok('事件时间是本地时区（与数据库当前时间相差 <2 分钟）', tz.length === 1 && Math.abs(Number(tz[0].drift)) < 120, tz[0] && tz[0].drift);
    const [lg] = await pool.query("SELECT COUNT(*) n FROM curve2_device_call WHERE capability='vlm_review' AND source='AI 视觉复核' AND device='live-photo' AND created_at>=?", [ledgerFrom]);
    ok('台账记了一笔 vlm_review', Number(lg[0].n) === 1);

    queue.push(PASS);
    r = await post({ rule: 'helmet', store: STORE, image: IMG });
    ok('未见违规 → pass，不生成事件', r.status === 200 && r.j.verdict === 'pass' && r.j.event === null);
    queue.push({ verdict: 'violation', confidence: 0.41, observed: '似乎有人', evidence: '画面模糊', tags: [], suggestion: '无需处置' });
    r = await post({ rule: 'helmet', store: STORE, image: IMG });
    ok('低置信度违规 → 降级为不确定，不生成事件', r.status === 200 && r.j.verdict === 'uncertain' && r.j.downgraded === true && r.j.event === null);
    queue.push({ verdict: 'uncertain', confidence: 0.9, observed: '画面是会议室', evidence: '', tags: [], suggestion: '无需处置' });
    r = await post({ rule: 'intrusion', store: STORE, image: IMG });
    ok('模型自判不确定 → 不生成事件', r.status === 200 && r.j.verdict === 'uncertain' && r.j.event === null);
    queue.push({ __raw: '我觉得画面里有人，但说不好。' }, PASS);
    r = await post({ rule: 'helmet', store: STORE, image: IMG });
    ok('第一次输出不是 JSON → 重试一次后成功', r.status === 200 && r.j.attempts === 2 && r.j.verdict === 'pass');
    queue.push({ __raw: '还是不是 JSON' }, { __raw: '依然不是' });
    r = await post({ rule: 'helmet', store: STORE, image: IMG });
    ok('两次都不是 JSON → 502 如实报失败，不编造、不生成事件', r.status === 502 && r.j.reason === 'VLM_BAD_OUTPUT' && !('verdict' in r.j));
    queue.push(BAD);
    r = await post({ rule: 'custom', custom: '有没有人没戴口罩', store: STORE, image: IMG });
    ok('自定义规则 → 走通用事件类型，规则原文可追溯', r.status === 200 && !!r.j.event && r.j.event.event_type === 'vlm_rule' && r.j.rule.question === '有没有人没戴口罩');
    const [cnt] = await pool.query('SELECT COUNT(*) n FROM smb_event WHERE customer_ref=?', [ref]);
    ok('这家店只落了违规的 2 条', Number(cnt[0].n) === 2, 'n=' + cnt[0].n);

    console.log('== 长尾规则 + 场景：事件进所选场景包，响应带回规则类型与标签层 ==');
    queue.push({ verdict: 'violation', confidence: 0.9, observed: '纸箱堆在消火栓前', facts: ['红色消火栓', '两个纸箱'], evidence: '两个纸箱堆在消火栓正前方', tags: ['消火栓', '纸箱'], suggestion: '移走纸箱' });
    r = await post({ rule: 'hydrant', store: STORE, image: IMG });
    ok('长尾规则 hydrant → violation + 事件类型 vlm_rule', r.status === 200 && r.j.verdict === 'violation' && !!r.j.event && r.j.event.event_type === 'vlm_rule', r.j.event);
    ok('响应标明 kind=longtail，带 tail 说明与场景', !!r.j.rule && r.j.rule.kind === 'longtail' && r.j.rule.tail.length > 10 && r.j.scene.code === 'store_basic');
    ok('标签层 facts 原样带回', Array.isArray(r.j.facts) && r.j.facts.length === 2 && r.j.facts[0] === '红色消火栓');
    const [evH] = await pool.query('SELECT pack_code, event_type FROM smb_event WHERE id=?', [r.j.event.id]);
    ok('库里的事件落在门店包', evH.length === 1 && evH[0].pack_code === 'store_basic' && evH[0].event_type === 'vlm_rule', evH[0]);
    queue.push({ verdict: 'violation', confidence: 0.88, observed: '猫在操作台上', facts: ['一只猫', '不锈钢操作台'], evidence: '猫站在操作台上', tags: ['宠物'], suggestion: '驱离并消毒' });
    r = await post({ rule: 'custom', custom: '后厨里有没有宠物', scene: 'kitchen_mingchu', store: STORE, image: IMG });
    const [evC] = await pool.query('SELECT pack_code, camera FROM smb_event WHERE id=?', [(r.j.event || {}).id]);
    ok('自定义规则带场景 → 事件进明厨亮灶包，camera 记下场景与规则原文', r.status === 200 && !!r.j.event && r.j.scene.code === 'kitchen_mingchu' && r.j.rule.kind === 'custom' && evC.length === 1 && evC[0].pack_code === 'kitchen_mingchu' && evC[0].camera.indexOf('自定义：后厨里有没有宠物') > 0, evC[0]);
    queue.push(PASS, PASS);
    r = await post({ rule: 'custom', custom: '随便一条规则', scene: 'no_such_scene', store: STORE, image: IMG });
    ok('自定义规则场景乱填 → 回落门店包，不报错', r.status === 200 && r.j.verdict === 'pass' && r.j.scene.code === 'store_basic');
    r = await post({ rule: 'helmet', store: STORE, image: IMG });
    ok('传统对照组规则仍可用，kind=classic', r.status === 200 && r.j.verdict === 'pass' && r.j.rule.kind === 'classic' && r.j.scene.code === 'factory_safety');
    const [cnt2] = await pool.query('SELECT COUNT(*) n FROM smb_event WHERE customer_ref=?', [ref]);
    ok('这家店现在共 4 条事件（后面两条未见违规，不落）', Number(cnt2[0].n) === 4, 'n=' + cnt2[0].n);

    console.log('== 验收：当天的事件必须被算进去（锚点日上界 bug 的回归断言）==');
    const month = localNow().slice(0, 7);
    const accP = await smbEvent.acceptance({ customer: STORE, pack_code: 'factory_safety', period: month });
    const accN = await smbEvent.acceptance({ customer: STORE, pack_code: 'factory_safety' });
    ok('带月份的验收能看到当天刚生成的事件', accP.ok === true && !/无事件|无有效事件/.test(JSON.stringify(accP.checks)), (accP.checks || []).map(c => c.key + '=' + c.got).join(', '));
    ok('带月份与不带月份，事件口径一致', accN.ok === true && accP.checks[1].got === accN.checks[1].got, accP.checks[1].got + ' vs ' + accN.checks[1].got);

    console.log('== 熔断：端点挂了就直说，不让演示者对着转圈等 ==');
    I.resetState();
    queue.push({ __throw: 'VLM_HTTP_500' }, { __throw: 'VLM_HTTP_500' }, { __throw: 'VLM_HTTP_500' }, PASS);
    for (let i = 0; i < 3; i++) r = await post({ rule: 'helmet', store: STORE, image: IMG });
    ok('HTTP 失败 → 502，不重试', r.status === 502 && r.j.reason === 'VLM_CALL_FAILED' && r.j.attempts === 1);
    r = await post({ rule: 'helmet', store: STORE, image: IMG });
    ok('连续 3 次失败 → 熔断，直说不可用（队列里的成功结果没被消费）', r.status === 503 && r.j.reason === 'VLM_UNAVAILABLE' && queue.length === 1);
    queue.length = 0;

    console.log('== 限额：单 IP 频率 + 全站日上限 ==');
    I.resetState(); I.L.ipPerMin = 3;
    queue.push(PASS, PASS, PASS, PASS);
    for (let i = 0; i < 3; i++) r = await post({ rule: 'helmet', store: STORE, image: IMG });
    ok('前 3 次正常', r.status === 200);
    r = await post({ rule: 'helmet', store: STORE, image: IMG });
    ok('第 4 次 → 429，且没打模型', r.status === 429 && r.j.reason === 'VLM_RATE_LIMITED' && queue.length === 1);
    queue.length = 0; I.L.ipPerMin = 1e9; I.resetState(); process.env.VLM_DAILY_CAP = '2';
    queue.push(PASS, PASS, PASS);
    await post({ rule: 'helmet', store: STORE, image: IMG });
    r = await post({ rule: 'helmet', store: STORE, image: 'bad' });
    ok('入参不合法不占日额度', r.status === 400);
    await post({ rule: 'helmet', store: STORE, image: IMG });
    r = await post({ rule: 'helmet', store: STORE, image: IMG });
    ok('第 3 次合法调用 → 429 今日额度已用完', r.status === 429 && r.j.reason === 'VLM_DAILY_CAP' && queue.length === 1);
    queue.length = 0; I.resetState();

    console.log('== 演示口令 ==');
    process.env.VLM_DEMO_CODE = 'open-sesame';
    r = await post({ rule: 'helmet', store: STORE, image: IMG });
    ok('配了口令：不带 → 403', r.status === 403 && r.j.reason === 'VLM_CODE_REQUIRED');
    r = await post({ rule: 'helmet', store: STORE, image: 'bad', code: 'wrong' });
    ok('口令错误 → 403（先于入参校验）', r.status === 403 && r.j.reason === 'VLM_CODE_INVALID');
    r = await post({ rule: 'nope', store: STORE, image: IMG, code: 'open-sesame' });
    ok('口令正确 → 进入入参校验', r.status === 400 && r.j.reason === 'VLM_RULE_UNKNOWN');
    const st2 = await (await fetch(base + '/api/curve2/vlm/status')).json();
    ok('status 只说"有口令"，不泄露口令', st2.locked === true && !JSON.stringify(st2).includes('sesame'));
  } finally {
    restore(save);
    I.L.ipPerMin = save.min; I.L.ipPerDay = save.day; I.resetState();
    // 只清自造的数据：自造门店的事件/验收，以及本次运行开始之后写入的复核台账
    const q = async (sql, vals) => (await pool.query(sql, vals))[0];
    const a = await q('DELETE FROM smb_event WHERE customer_ref=?', [ref]);
    const b = await q('DELETE FROM smb_acceptance WHERE customer_ref=?', [ref]);
    const c = await q("DELETE FROM curve2_device_call WHERE capability='vlm_review' AND device='live-photo' AND created_at>=?", [ledgerFrom]);
    console.log('清理自造数据：事件 ' + a.affectedRows + ' / 验收 ' + b.affectedRows + ' / 台账 ' + c.affectedRows);
    srv.close(); await pool.end();
  }
}
function restore(save) {
  const pairs = { VLM_MODEL: save.m, VLM_DAILY_CAP: save.cap, VLM_DEMO_CODE: save.code };
  for (const k of Object.keys(pairs)) { if (pairs[k] === undefined) delete process.env[k]; else process.env[k] = pairs[k]; }
}

// ── 真实传输层：用一个本地假端点，把"发 HTTP 请求 → 收响应"这一跳真跑一遍 ──────
// 上面那组在更高一层注入假模型，callModel（拼请求、带 Authorization、读 usage、超时、抓错误体）没被跑到。
// 这一段是到时候唯一真正对接厂商的代码，值得单独过一遍。
async function transport() {
  const http = require('http');
  const got = [];                                   // 假端点收到的每个请求
  const mode = { queue: [], content: '', delayMs: 0, status: 200 };   // queue 优先：按顺序给出正文，用完回落到 content
  const mock = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      let parsed = null; try { parsed = JSON.parse(body); } catch (e) { /* 记成 null */ }
      got.push({ url: req.url, auth: req.headers.authorization, body: parsed });
      const send = () => {
        if (mode.status !== 200) { res.writeHead(mode.status, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'this model does not support image input' } })); return; }
        const content = mode.queue.length ? mode.queue.shift() : mode.content;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }], usage: { prompt_tokens: 1234, completion_tokens: 56 } }));
      };
      if (mode.delayMs) setTimeout(send, mode.delayMs); else send();
    });
  });
  await new Promise(r => mock.listen(0, '127.0.0.1', r));
  const keys = ['VLM_MODEL', 'VLM_BASE_URL', 'VLM_API_KEY', 'VLM_EXTRA_BODY_JSON', 'VLM_TIMEOUT_MS', 'VLM_DEMO_CODE', 'VLM_DAILY_CAP'];
  const save = {}; keys.forEach(k => { save[k] = process.env[k]; });
  const mysql = require('mysql2/promise');
  const pool = mysql.createPool({ host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306), user: process.env.DB_USER || 'test', password: process.env.DB_PASSWORD || 'test@fftime', database: process.env.DB_NAME || 'zhuque', connectionLimit: 3, charset: 'utf8mb4' });
  smbEvent.attachPool(pool);
  const llm = require('./llm');
  await llm.attachPool(pool);                           // 否则 recordUsage 无处可记
  const app = express();
  app.use(express.json({ limit: '10mb' }));
  vlm.register({ app, pool });                          // 不注入：这一组走真实的 callModel
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const post = async () => {
    const r = await fetch('http://127.0.0.1:' + srv.address().port + '/api/curve2/vlm/review', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ rule: 'helmet', store: 'zz-vlm-transport', image: IMG, code: 'open-sesame' }) });
    return { status: r.status, j: await r.json() };
  };
  const VIOL = JSON.stringify({ verdict: 'violation', confidence: 0.9, observed: '有人未戴安全帽', evidence: '头部无帽', tags: ['安全帽'], suggestion: '佩戴' });
  try {
    process.env.VLM_BASE_URL = 'http://127.0.0.1:' + mock.address().port + '/v1';
    process.env.VLM_API_KEY = 'mock-key'; process.env.VLM_MODEL = 'mock-vl';
    process.env.VLM_DEMO_CODE = 'open-sesame'; delete process.env.VLM_EXTRA_BODY_JSON; delete process.env.VLM_TIMEOUT_MS;
    I.resetState();

    console.log('== 真实传输层：请求怎么发出去 ==');
    mode.content = VIOL;
    let r = await post();
    ok('正常响应 → 判定解析成功', r.status === 200 && r.j.verdict === 'violation' && r.j.model === 'mock-vl' && r.j.confidence === 0.9);
    const req0 = got[0] || {};
    ok('打到 /chat/completions，带 Bearer key', req0.url === '/v1/chat/completions' && req0.auth === 'Bearer mock-key');
    const part = req0.body && req0.body.messages && req0.body.messages[1] && req0.body.messages[1].content;
    ok('请求体：模型名正确，图片与规则在同一条 user 消息里', !!req0.body && req0.body.model === 'mock-vl' && Array.isArray(part) && part[0].type === 'text' && part[1].image_url.url === IMG);
    ok('请求体：温度与输出上限在', !!req0.body && req0.body.temperature === 0.1 && req0.body.max_tokens === 900);
    const [u] = await pool.query("SELECT * FROM llm_usage WHERE model='mock-vl' ORDER BY id DESC LIMIT 1");
    ok('用量记进了 llm_usage（token 数与供应商标签）', u.length === 1 && Number(u[0].prompt_tokens) === 1234 && Number(u[0].completion_tokens) === 56 && u[0].provider === 'VLM_API_KEY', u[0] && { in: u[0].prompt_tokens, out: u[0].completion_tokens });
    ok('违规生成了事件', !!(r.j.event && r.j.event.id));

    console.log('== 真实传输层：厂商不按常理出牌的时候 ==');
    let n0 = got.length;
    mode.queue = ['这张图里有人。', VIOL];
    r = await post();
    ok('第一次只回了一句人话 → 自动重试，共发 2 次请求', got.length - n0 === 2 && r.status === 200 && r.j.attempts === 2 && r.j.verdict === 'violation');
    n0 = got.length;
    mode.queue = ['请提供图片，我才能回答颜色。', '请提供图片，我才能回答颜色。'];     // 2026-12-13 实测到的故障形态：端点收下图片字段、静默丢掉
    r = await post();
    ok('端点静默丢图（两次都答"请提供图片"）→ 502，不把这句话当判定', r.status === 502 && r.j.reason === 'VLM_BAD_OUTPUT' && got.length - n0 === 2);
    mode.status = 400; n0 = got.length;
    r = await post();
    ok('HTTP 400 → 502，不重试', r.status === 502 && r.j.reason === 'VLM_CALL_FAILED' && got.length - n0 === 1);
    mode.status = 200; mode.content = ''; r = await post();
    ok('正文为空（思考吃光预算的典型症状）→ 502', r.status === 502 && r.j.reason === 'VLM_BAD_OUTPUT');
    I.resetState();                                      // 上面连续失败已触发熔断；超时用例要单独看
    mode.delayMs = 5600; process.env.VLM_TIMEOUT_MS = '5000'; mode.content = VIOL;
    const t0 = Date.now(); r = await post();
    ok('超过 VLM_TIMEOUT_MS → 按时放弃，不干等', r.status === 502 && r.j.reason === 'VLM_CALL_FAILED' && Date.now() - t0 < 9000, (Date.now() - t0) + 'ms');
  } finally {
    keys.forEach(k => restore1(k, save[k]));
    const q = async (sql, vals) => (await pool.query(sql, vals))[0];
    await q('DELETE FROM smb_event WHERE customer_ref=?', [smbEvent.customerRef('zz-vlm-transport')]);
    await q("DELETE FROM curve2_device_call WHERE capability='vlm_review' AND device='live-photo' AND created_at>=?", [localNow().slice(0, 10) + ' 00:00:00']);
    await q("DELETE FROM llm_usage WHERE model='mock-vl'");
    srv.close(); mock.close(); await pool.end();
  }
}
function restore1(k, v) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }

// ── 实弹：真实视觉模型 + 你的照片 + 一张纯白图 ───────────────────────────────
// PNG 编码器（最小实现，只为生成一张纯白对照图；不引依赖）
function whitePng(w, h) {
  const zlib = require('zlib');
  const crcTable = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcTable[n] = c >>> 0; }
  const crc = (b) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type, 'ascii'), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, 255)]);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
async function live() {
  const c0 = I.cfg();
  if (!c0.configured) { console.log('未配置视觉模型：请先在 .env 写入 VLM_MODEL（必要时加 VLM_BASE_URL / VLM_API_KEY）。文本模型不会被当作视觉模型使用。'); process.exit(2); }
  if (!IMAGE || !fs.existsSync(IMAGE)) { console.log('用法：node verify_curve2_vlm.js --live <图片路径（JPG/PNG/WebP，≤2MB）>'); process.exit(2); }
  const buf = fs.readFileSync(IMAGE);
  const mime = buf[0] === 0xff && buf[1] === 0xd8 ? 'image/jpeg' : buf[0] === 0x89 && buf[1] === 0x50 ? 'image/png' : buf.slice(8, 12).toString('ascii') === 'WEBP' ? 'image/webp' : null;
  if (!mime) { console.log('不是 JPG / PNG / WebP 图片（按文件头判断）。'); process.exit(2); }
  if (buf.length > 2 * 1024 * 1024) { console.log('图片超过 2MB（' + Math.round(buf.length / 1024) + 'KB），请先缩小。'); process.exit(2); }

  const mysql = require('mysql2/promise');
  const pool = mysql.createPool({ host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306), user: process.env.DB_USER || 'test', password: process.env.DB_PASSWORD || 'test@fftime', database: process.env.DB_NAME || 'zhuque', connectionLimit: 3, charset: 'utf8mb4' });
  smbEvent.attachPool(pool);
  const app = express();
  app.use(express.json({ limit: '10mb' }));
  vlm.register({ app, pool });                                   // 不注入：走真实模型
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = 'http://127.0.0.1:' + srv.address().port;
  const STORE = 'verify-vlm-live';
  const ref = smbEvent.customerRef(STORE);
  const ledgerFrom = localNow();
  const shoot = async (image, label) => {
    const t0 = Date.now();
    const r = await fetch(base + '/api/curve2/vlm/review', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ rule: 'helmet', store: STORE, image }) });
    const j = await r.json();
    console.log('[' + label + '] HTTP ' + r.status + ' · ' + (Date.now() - t0) + 'ms');
    if (!j.ok) { console.log('   失败：' + j.reason + ' — ' + (j.hint || '')); return null; }
    console.log('   判定=' + j.verdict + '  置信度=' + j.confidence + (j.downgraded ? '（模型原判 ' + j.model_verdict + '，置信度不足已降级）' : '') + '  模型耗时=' + j.ms + 'ms' + (j.attempts > 1 ? '  重试 1 次' : ''));
    console.log('   画面里：' + j.observed);
    console.log('   依据：' + (j.evidence || '（模型未给出）'));
    console.log('   标签：' + (j.tags || []).join(' / ') + (j.event ? '   → 事件 #' + j.event.id : '   → 未生成事件'));
    return j;
  };
  let real = null, blank = null;
  try {
    console.log('模型：' + c0.model + '   端点：' + c0.base + '   规则：' + I.RULES[0].question);
    real = await shoot('data:' + mime + ';base64,' + buf.toString('base64'), '你的照片 ' + Math.round(buf.length / 1024) + 'KB');
    blank = await shoot('data:image/png;base64,' + whitePng(640, 400).toString('base64'), '对照·纯白图');
    console.log('\n== 实弹判定 ==');
    ok('真实照片得到结构化判定', !!real && ['violation', 'pass', 'uncertain'].includes(real.verdict));
    if (real && blank) {
      const same = String(real.observed).trim() === String(blank.observed).trim();
      ok('模型真的在看图：照片与纯白图的画面描述不同', !same, same ? { 两张图的描述完全相同: real.observed } : undefined);
      ok('纯白图没有被判成违规（不会睁眼说瞎话）', blank.verdict !== 'violation', { 纯白图判定: blank.verdict, 画面里: blank.observed });
    }
    console.log('\n以上是你的照片在这个模型上的真实表现。判定是否符合你肉眼所见，请自己核对一遍——脚本只能证明"它在看图、输出可用"，证明不了它看得准。');
  } finally {
    const q = async (sql, vals) => (await pool.query(sql, vals))[0];
    const a = await q('DELETE FROM smb_event WHERE customer_ref=?', [ref]);
    const c = await q("DELETE FROM curve2_device_call WHERE capability='vlm_review' AND device='live-photo' AND created_at>=?", [ledgerFrom]);
    console.log('清理实弹数据：事件 ' + a.affectedRows + ' / 台账 ' + c.affectedRows);
    srv.close(); await pool.end();
  }
}

(async () => {
  try {
    if (LIVE) await live();
    else { unit(); await chain(); await transport(); }
  } catch (e) { fail++; fails.push('SCRIPT ERROR'); console.log('SCRIPT ERROR: ' + (e && e.stack || e)); }
  console.log('\nRESULT: ' + pass + ' PASS / ' + fail + ' FAIL' + (fails.length ? '\n失败项：' + fails.join('；') : ''));
  process.exit(fail ? 1 : 0);
})();
