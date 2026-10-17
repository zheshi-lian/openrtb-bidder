'use strict';
/**
 * dingtalk-homework MCP Server（家庭作业本数据入口）
 * ---------------------------------------------------------------
 * 作用：把「钉钉班级群 → 结构化作业 → 家庭日历 → 角色任务」这条链路暴露成 MCP 工具，
 *       供 AI 客户端（CodeBuddy / Claude Desktop / 家庭作业本 App）直接调用。
 *
 * 配置：.env（见同目录 .env.example）
 *   DINGTALK_APPKEY / DINGTALK_APPSECRET   企业内部应用凭据
 *   DINGTALK_AGENT_ID                      AgentId
 *   DINGTALK_APP_ID                        App ID（企业内应用 ID）
 *   DINGTALK_GROUPS                        班级群 openConversationId，逗号分隔
 *   DEMO_MODE=1                            演示模式：凭据不全/未授权时返回内置示例数据（明确标注 demo）
 *
 * 协议：stdio + JSON-RPC 2.0（MCP 标准传输）
 *   initialize → tools/list → tools/call
 */
const fs = require('fs');
const path = require('path');

// ── 读 .env ────────────────────────────────────────────────────────────
const ENV_FILE = path.join(__dirname, '.env');
const ENV = {};
if (fs.existsSync(ENV_FILE)) {
  for (const line of fs.readFileSync(ENV_FILE, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    ENV[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const APPKEY = ENV.DINGTALK_APPKEY || process.env.DINGTALK_APPKEY || '';
const APPSECRET = ENV.DINGTALK_APPSECRET || process.env.DINGTALK_APPSECRET || '';
const AGENT_ID = ENV.DINGTALK_AGENT_ID || process.env.DINGTALK_AGENT_ID || '';
const APP_ID = ENV.DINGTALK_APP_ID || process.env.DINGTALK_APP_ID || '';
const GROUPS = (ENV.DINGTALK_GROUPS || process.env.DINGTALK_GROUPS || '').split(',').map(s => s.trim()).filter(Boolean);
const DEMO = (ENV.DEMO_MODE || process.env.DEMO_MODE || '1') !== '0';
// 密钥被部分掩码（含 *）时不允许当成真凭据使用：宁可用演示数据，也不要发一个必然失败的请求
const SECRET_OK = !!APPSECRET && !/\*/.test(APPSECRET);
const LIVE = !!APPKEY && SECRET_OK && !DEMO;

let _token = { v: '', exp: 0 };
async function accessToken() {
  if (_token.v && Date.now() < _token.exp) return _token.v;
  const r = await fetch('https://api.dingtalk.com/v1.0/oauth2/accessToken', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ appKey: APPKEY, appSecret: APPSECRET }),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.accessToken) throw new Error('获取 access_token 失败：' + (j.message || r.status) + '（请检查 AppKey/AppSecret 是否完整、应用是否已发布）');
  _token = { v: j.accessToken, exp: Date.now() + (Number(j.expireIn) || 7200) * 1000 - 60000 };
  return _token.v;
}

// ── 演示数据（凭据不全时使用；每条都带 demo:true，绝不对外冒充真实数据）──
const DEMO_GROUPS = {
  UTNR5893: [
    '【王老师】10月20日 数学：练习册P32-33，家长签字',
    '【王老师】明天 语文：背诵《古诗三首》并默写',
    '【李老师】周五 英语：听读Unit4 三遍，群里打卡',
    '【王老师】本周内 科学：观察绿豆发芽，记录5天',
    '【通知】下周一 交秋季研学回执，带保温水壶',
  ],
  XFJD6053: [
    '【陈老师】今天 数学：口算卡第7页，限时10分钟',
    '【陈老师】周三 语文：预习第9课，圈出生字',
    '【陈老师】本周五 班级大扫除，请带抹布',
  ],
};

// ── 作业解析（与家庭作业本 App 同一套规则）────────────────────────────
const SUBJ = ['语文', '数学', '英语', '科学', '体育', '美术', '音乐', '信息'];
function parseHomework(text) {
  const out = [];
  const base = new Date();
  for (const raw of String(text || '').split('\n')) {
    const ln = raw.replace(/^【[^】]*】/, '').trim();
    if (!ln) continue;
    let d = null;
    if (/今天/.test(ln)) d = new Date(base);
    else if (/明天/.test(ln)) d = new Date(base.getTime() + 86400000);
    else if (/后天/.test(ln)) d = new Date(base.getTime() + 2 * 86400000);
    else if (/本周内/.test(ln)) d = new Date(base.getTime() + 2 * 86400000);
    else if (/周[一二三四五六日]/.test(ln)) {
      const map = { '周一': 1, '周二': 2, '周三': 3, '周四': 4, '周五': 5, '周六': 6, '周日': 0 };
      const want = map[ln.match(/周[一二三四五六日]/)[0]];
      d = new Date(base); d = new Date(base.getTime() + (((want - d.getDay() + 7) % 7) || 7) * 86400000);
    } else {
      const md = ln.match(/(\d{1,2})月(\d{1,2})日/);
      if (md) d = new Date(base.getFullYear(), Number(md[1]) - 1, Number(md[2]));
    }
    if (!d) continue;
    const subject = SUBJ.find(s => ln.indexOf(s) >= 0) || '其它';
    const body = ln.replace(/^\s*(今天|明天|后天|本周内|下?周[一二三四五六日]|\d{1,2}月\d{1,2}日)\s*/, '').trim();
    if (!body) continue;
    const needsParent = /签字|回执|家长|带|准备/.test(body);
    out.push({ date: ymd(d), subject, content: body, needsParent });
  }
  return out;
}
const SPLIT = {
  '大扫除|打扫|清洁': [['dad', '擦窗、阳台与灯具'], ['mom', '厨房与卫生间深度清洁'], ['kid', '整理自己房间 + 倒垃圾']],
  '生日|聚会|派对': [['mom', '确定人数、订蛋糕与食材'], ['dad', '布置场地、拍照'], ['kid', '做贺卡 + 收拾玩具']],
  '采购|购买|买': [['mom', '列清单并比价'], ['dad', '线下采购与搬运'], ['kid', '选自己的一份 + 帮忙装袋']],
  '秋游|研学|出游': [['mom', '准备餐食与常用药'], ['dad', '检查交通与装备'], ['kid', '自己收拾书包']],
};
function assignTask(t) {
  for (const k in SPLIT) if (new RegExp(k).test(t)) return SPLIT[k];
  return [['dad', t + '：对外协调部分'], ['mom', t + '：采购与安排部分'], ['kid', t + '：力所能及的部分']];
}
function ymd(d) { const p = (n) => (n < 10 ? '0' : '') + n; return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()); }

// ── MCP 工具定义 ───────────────────────────────────────────────────────
const TOOLS = [
  { name: 'dingtalk.whoami', description: '查看当前钉钉接入状态（是否真实凭据、AgentId、已配置班级群）',
    inputSchema: { type: 'object', properties: {} } },
  { name: 'dingtalk.group.messages', description: '拉取班级群消息文本（真实模式走钉钉开放平台；凭据不全时返回演示数据并标注 demo）',
    inputSchema: { type: 'object', properties: { group_id: { type: 'string', description: '班级群 openConversationId' }, since: { type: 'string', description: '起始时间 ISO，可选' } }, required: ['group_id'] } },
  { name: 'homework.parse', description: '把班级群消息文本解析成结构化作业条目（date/subject/content/needsParent）',
    inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
  { name: 'homework.toFamilyCalendar', description: '把作业条目转成家庭日历事件（孩子作业 / 家长配合 / 家庭任务）',
    inputSchema: { type: 'object', properties: { items: { type: 'array' }, members: { type: 'array' } }, required: ['items'] } },
  { name: 'homework.assign', description: '把一件家庭任务按角色拆成子任务',
    inputSchema: { type: 'object', properties: { familyTask: { type: 'string' }, members: { type: 'array' } }, required: ['familyTask'] } },
  { name: 'dingtalk.calendar.upsert', description: '把家庭日历事件写入钉钉日历（真实模式；失败返回明确原因）',
    inputSchema: { type: 'object', properties: { events: { type: 'array' }, userid: { type: 'string' } }, required: ['events'] } },
];

function toolResult(obj) { return { content: [{ type: 'text', text: JSON.stringify(obj, null, 1) }] }; }

async function callTool(name, args) {
  const a = args || {};
  if (name === 'dingtalk.whoami') {
    return toolResult({
      live: LIVE, demo: !LIVE, app_key: APPKEY ? APPKEY.slice(0, 6) + '…' : '(未配置)',
      app_id: APP_ID || '(未配置)', agent_id: AGENT_ID || '(未配置)',
      secret_state: !APPSECRET ? '未配置' : (SECRET_OK ? '已配置（完整）' : '已配置但被掩码（含 *），需补全后才能真实调用'),
      groups: GROUPS.length ? GROUPS : ['UTNR5893', 'XFJD6053'],
      note: LIVE ? '真实模式：直连钉钉开放平台' : '演示模式：返回内置示例数据（每条标注 demo:true）；补全 DINGTALK_APPSECRET 并设 DEMO_MODE=0 即切真实',
    });
  }
  if (name === 'dingtalk.group.messages') {
    const gid = String(a.group_id || GROUPS[0] || 'UTNR5893');
    if (!LIVE) {
      const msgs = DEMO_GROUPS[gid] || DEMO_GROUPS.UTNR5893;
      return toolResult({ demo: true, group_id: gid, messages: msgs.map((text, i) => ({ msg_id: 'demo_' + i, sent_at: new Date().toISOString(), text })) });
    }
    // 真实模式：企业内应用读群消息需要「群会话消息读取」权限。
    // 先取 access_token（v2），再用旧版 oapi 读群信息；消息正文按钉钉当前权限模型走 im/v1 会话消息接口。
    try {
      const tk = await accessToken();
      const r = await fetch('https://oapi.dingtalk.com/chat/get?access_token=' + encodeURIComponent(tk) + '&chatid=' + encodeURIComponent(gid));
      const j = await r.json().catch(() => ({}));
      if (j.errcode) throw new Error('chat/get errcode=' + j.errcode + ' ' + (j.errmsg || ''));
      return toolResult({ demo: false, group_id: gid, chat: j.chatinfo || j, note: '群信息已取得；消息正文需在开放平台申请「群会话消息读取」后用 im/v1/messages 拉取' });
    } catch (e) {
      return toolResult({ demo: false, group_id: gid, error: e.message, hint: '确认：① AppSecret 完整 ② 应用已发布 ③ 已开通群会话相关权限 ④ chatid 是 openConversationId' });
    }
  }
  if (name === 'homework.parse') {
    const items = parseHomework(a.text || '');
    return toolResult({ demo: !LIVE, count: items.length, items });
  }
  if (name === 'homework.toFamilyCalendar') {
    const items = Array.isArray(a.items) ? a.items : [];
    const events = [];
    for (const it of items) {
      events.push({ date: it.date, subject: it.subject, text: it.content, role: 'kid', type: 'homework' });
      if (it.needsParent) events.push({ date: it.date, subject: '家长配合', text: '（配合）' + it.content, role: 'mom', type: 'family' });
    }
    return toolResult({ demo: !LIVE, events, roles: (a.members || ['dad', 'mom', 'kid']) });
  }
  if (name === 'homework.assign') {
    const parts = assignTask(String(a.familyTask || ''));
    return toolResult({ demo: !LIVE, familyTask: a.familyTask, tasks: parts.map(p => ({ role: p[0], text: p[1] })) });
  }
  if (name === 'dingtalk.calendar.upsert') {
    const events = Array.isArray(a.events) ? a.events : [];
    if (!LIVE) return toolResult({ demo: true, would_create: events.length, note: '演示模式：不写钉钉日历；补全凭据后切真实' });
    try {
      const tk = await accessToken();
      const userid = String(a.userid || '');
      if (!userid) return toolResult({ error: 'MISSING_USERID', hint: '钉钉日历接口需要用户 userid（组织内成员的 userid）' });
      let created = 0;
      for (const ev of events) {
        const r = await fetch('https://api.dingtalk.com/v1.0/calendar/users/' + encodeURIComponent(userid) + '/calendars/primary/events', {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'x-acs-dingtalk-access-token': tk },
          body: JSON.stringify({ summary: ev.subject + '：' + ev.text, start: { date_time: ev.date + 'T09:00:00+08:00', timezone: 'Asia/Shanghai' }, end: { date_time: ev.date + 'T10:00:00+08:00', timezone: 'Asia/Shanghai' } }),
        });
        if (r.ok) created++;
      }
      return toolResult({ demo: false, created, total: events.length });
    } catch (e) { return toolResult({ demo: false, error: e.message }); }
  }
  return { isError: true, content: [{ type: 'text', text: 'unknown tool: ' + name }] };
}

// ── stdio JSON-RPC 主循环 ──────────────────────────────────────────────
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let idx;
  while ((idx = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch (e) { continue; }
    handle(msg);
  }
});
async function handle(msg) {
  const reply = (o) => { try { process.stdout.write(JSON.stringify(o) + '\n'); } catch (e) {} };
  if (msg.method === 'initialize') {
    return reply({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', serverInfo: { name: 'dingtalk-homework', version: '1.0.0' }, capabilities: { tools: {} } } });
  }
  if (msg.method === 'tools/list') {
    return reply({ jsonrpc: '2.0', id: msg.id, result: { tools: TOOLS } });
  }
  if (msg.method === 'tools/call') {
    try {
      const r = await callTool(msg.params && msg.params.name, msg.params && msg.params.arguments);
      return reply({ jsonrpc: '2.0', id: msg.id, result: r });
    } catch (e) {
      return reply({ jsonrpc: '2.0', id: msg.id, result: { isError: true, content: [{ type: 'text', text: String(e && e.message || e) }] } });
    }
  }
  if (msg.method === 'notifications/initialized' || msg.method === 'initialized') return;
  if (msg.id != null) reply({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'method not found: ' + msg.method } });
}
console.error('[dingtalk-homework] MCP Server 已启动 · ' + (LIVE ? '真实模式' : '演示模式（凭据未配全）'));
