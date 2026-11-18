'use strict';
/**
 * 家庭作业本 · 钉钉班级群数据入口 + 日历管理 Agent（服务端模块）
 * ---------------------------------------------------------------
 * 数据入口：钉钉 Stream 长连接（企业内部应用的机器人收群消息）。
 *   凭据与群配置的唯一事实源 = mcp-dingtalk/.env：
 *     DINGTALK_APPKEY / DINGTALK_APPSECRET / DEMO_MODE
 *     DINGTALK_GROUPS  班级群 openConversationId（逗号分隔）
 *     FAMILY_GROUPS    JSON：[{id,label,short,dismissal}] 放学时间等（缺省用内置三群默认值）
 *
 * 放学时间门控：每个群配 dismissal(HH:MM)。只有"今天放学时间之后推送"的群消息
 *   才会被拉取成作业——老师就是在放学前后把作业发进群的，白天拉到的多半是旧消息
 *   或闲聊。未放学的群返回 beforeDismissal + 倒计时，不返今天的新作业。
 *
 * 隐私与口径纪律：
 *   - 只存配置群的消息；只向 HTTP 层产出【结构化条目】（日期/科目/内容/角色），
 *     聊天原文仅存本地 store、不进响应；
 *   - 凭据不全 / DEMO_MODE=1 时明确返回未就绪，【绝不用演示数据冒充真实拉取】；
 *   - 所有异常本地吞掉并记状态，绝不让热路径崩服务。
 */
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const DING_ENV_FILE = path.join(ROOT, 'mcp-dingtalk', '.env');
const STORE_FILE = path.join(ROOT, 'data', 'family_homework_store.json');
const STORE_TMP = STORE_FILE + '.tmp';

// ── 读 mcp-dingtalk/.env（钉钉凭据单一事实源，与 MCP Server 共用）──
function loadDingEnv() {
  const out = {};
  try {
    if (!fs.existsSync(DING_ENV_FILE)) return out;
    for (const line of fs.readFileSync(DING_ENV_FILE, 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (!m || line.trim().startsWith('#')) continue;
      out[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch (e) { /* 读不到就按未配置处理 */ }
  return out;
}
const DING = loadDingEnv();
const APPKEY = DING.DINGTALK_APPKEY || process.env.DINGTALK_APPKEY || '';
const APPSECRET = DING.DINGTALK_APPSECRET || process.env.DINGTALK_APPSECRET || '';
const DEMO = (DING.DEMO_MODE || process.env.DEMO_MODE || '1') !== '0';
const SECRET_OK = !!APPSECRET && !/\*/.test(APPSECRET);
// 2026-11-18 停用：家庭侧已无钉钉相关产品，默认不再连接钉钉（不发任何钉钉 API 请求、不收群消息）。
// 凭据保留在 mcp-dingtalk/.env 不动；如需恢复实时通道，设 FAMILY_DINGTALK=1（进程环境或 mcp-dingtalk/.env 均可）。
const ENABLED = (DING.FAMILY_DINGTALK || process.env.FAMILY_DINGTALK || '') === '1';
const LIVE = ENABLED && !!APPKEY && SECRET_OK && !DEMO;

// ── 班级群配置（默认值 = 2026-10-19 用户实测提供的三个会话）──
const DEFAULT_GROUPS = [
  { id: 'cid8evcs2LZbv876FmtWvV4Cw==', label: '哥哥 · 滨文中学九(6)班', short: '2024级6班(906)', dismissal: '17:30' },
  { id: 'cid8Q0pt/G2HWYyk4qJwYe06g==', label: '妹妹 · 钱江湾小学通知渠道', short: '工作通知：杭州市钱江湾小学', dismissal: '16:00' },
  { id: 'cid4g/QGbYC1VexzNBbfSFV4A==', label: '滨文中学官方通知（可选）', short: '工作通知：浙江省杭州滨文中学', dismissal: '00:00' },
];
function loadGroups() {
  let raw = DING.FAMILY_GROUPS || process.env.FAMILY_GROUPS || '';
  if (raw) {
    try {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr) && arr.length) {
        return arr.map(g => ({
          id: String(g.id || ''), label: String(g.label || g.id || '班级群'),
          short: String(g.short || ''), dismissal: /^\d{1,2}:\d{2}$/.test(String(g.dismissal)) ? String(g.dismissal) : '17:30',
        })).filter(g => g.id);
      }
    } catch (e) { /* 配置坏了回落默认 */ }
  }
  const ids = (DING.DINGTALK_GROUPS || process.env.DINGTALK_GROUPS || '').split(',').map(s => s.trim()).filter(Boolean);
  if (ids.length) return ids.map((id, i) => ({ id, label: '班级群 ' + (i + 1), short: '', dismissal: '17:30' }));
  return DEFAULT_GROUPS;
}
const GROUPS = loadGroups();
const GROUP_MAP = {};
GROUPS.forEach(g => { GROUP_MAP[g.id] = g; });

// ── 本地存储（原子写；消息按 msgId 去重）──
const MAX_MESSAGES = 3000, MAX_EVENTS = 2000;
let store = { seq: 1, messages: [], events: [], pulledMsgIds: [], lastPull: null };
function loadStore() {
  try {
    if (fs.existsSync(STORE_FILE)) {
      const j = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
      if (j && typeof j === 'object') {
        store = {
          seq: Number(j.seq) || 1,
          messages: Array.isArray(j.messages) ? j.messages : [],
          events: Array.isArray(j.events) ? j.events : [],
          pulledMsgIds: Array.isArray(j.pulledMsgIds) ? j.pulledMsgIds : [],
          lastPull: j.lastPull || null,
        };
      }
    }
  } catch (e) { /* 存储损坏不崩，从空开始 */ }
}
function saveStore() {
  try {
    if (store.messages.length > MAX_MESSAGES) store.messages = store.messages.slice(-MAX_MESSAGES);
    if (store.events.length > MAX_EVENTS) store.events = store.events.slice(-MAX_EVENTS);
    fs.writeFileSync(STORE_TMP, JSON.stringify(store));
    fs.renameSync(STORE_TMP, STORE_FILE);
  } catch (e) { /* 磁盘问题不崩 */ }
}
loadStore();

// ── Stream 客户端（Node 22 全局 WebSocket；ticket 走 query，实测可连）──
const stream = { enabled: false, connected: false, since: 0, lastFrameAt: 0, lastMessageAt: 0, reconnects: 0, lastError: '' };
let _ws = null, _timer = null, _backoff = 2000;
let _token = { v: '', exp: 0 };
async function accessToken() {
  if (_token.v && Date.now() < _token.exp) return _token.v;
  const r = await fetch('https://api.dingtalk.com/v1.0/oauth2/accessToken', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ appKey: APPKEY, appSecret: APPSECRET }),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.accessToken) throw new Error('获取 access_token 失败：' + (j.message || r.status));
  _token = { v: j.accessToken, exp: Date.now() + (Number(j.expireIn) || 7200) * 1000 - 60000 };
  return _token.v;
}

async function openTicket() {
  const r = await fetch('https://api.dingtalk.com/v1.0/gateway/connections/open', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      clientId: APPKEY, clientSecret: APPSECRET, ua: 'applink-family-homework/1.0',
      subscriptions: [
        { type: 'EVENT', topic: '*' },
        { type: 'CALLBACK', topic: '/v1.0/im/bot/messages/get' },
      ],
    }),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.endpoint || !j.ticket) throw new Error('connections/open 失败：' + JSON.stringify(j).slice(0, 200));
  return j;
}

function ackFrame(frame) {
  // 数据帧回 ack：镜像 code/headers + message=OK（钉钉 Stream 协议惯例）
  try {
    _ws.send(JSON.stringify({ code: frame.code || 2, headers: frame.headers || {}, message: 'OK', data: '' }));
  } catch (e) { /* 连接已断，重连逻辑会兜 */ }
}

function handleFrame(raw) {
  stream.lastFrameAt = Date.now();
  let frame;
  try { frame = JSON.parse(raw); } catch (e) { return; }
  if (frame && frame.headers && frame.headers.messageId) ackFrame(frame);
  let payload = frame && frame.data;
  if (!payload || typeof payload !== 'string') return;
  let ev;
  try { ev = JSON.parse(payload); } catch (e) { return; }
  // 机器人收群消息（CALLBACK /v1.0/im/bot/messages/get）
  const cid = ev.conversationId || ev.openConversationId || (ev.chat && ev.chat.conversationId) || '';
  const g = GROUP_MAP[cid];
  if (!g) return;                      // 只收配置内的班级群，其他会话不存
  if (ev.conversationTitle && !g.realTitle) g.realTitle = String(ev.conversationTitle).slice(0, 60);  // 被动学到真实群名
  const text = (ev.text && ev.text.content) || ev.content || (ev.richText && ev.richText.content) || '';
  if (!text || !String(text).trim()) return;
  let sentAt = ev.createAt || ev.sentAt || ev.msgtime || Date.now();
  if (sentAt < 1e12) sentAt = sentAt * 1000;   // 兼容秒级时间戳
  const msgId = String(ev.msgId || (frame.headers && frame.headers.messageId) || (cid + '_' + sentAt));
  if (store.messages.some(m => m.msgId === msgId)) return;
  store.messages.push({
    msgId, groupId: cid, label: g.label,
    senderNick: String(ev.senderNick || ev.senderStaffId || '').slice(0, 40),
    text: String(text).slice(0, 500), sentAt, msgtype: String(ev.msgtype || 'text'),
  });
  stream.lastMessageAt = sentAt;
  saveStore();
}

function scheduleReconnect(delay) {
  if (_timer) clearTimeout(_timer);
  _timer = setTimeout(() => { connectOnce().catch(() => {}); }, delay);
}

async function connectOnce() {
  if (!LIVE) return;
  try {
    const t = await openTicket();    const ws = new WebSocket(t.endpoint + '?ticket=' + encodeURIComponent(t.ticket));
    _ws = ws;
    ws.onopen = () => {
      stream.connected = true; stream.since = Date.now(); stream.lastError = ''; _backoff = 2000;
      console.log('[family] 钉钉 Stream 已连接（' + GROUPS.length + ' 个班级群）');
    };
    ws.onmessage = (ev) => { try { handleFrame(typeof ev.data === 'string' ? ev.data : ''); } catch (e) {} };
    ws.onerror = () => { stream.lastError = 'ws error'; };
    ws.onclose = () => {
      stream.connected = false; stream.reconnects++;
      if (LIVE) scheduleReconnect(_backoff = Math.min(_backoff * 2, 30000));
    };
  } catch (e) {
    stream.lastError = String(e && e.message || e).slice(0, 200);
    stream.connected = false;
    scheduleReconnect(_backoff = Math.min(_backoff * 2, 30000));
  }
}

function startStream() {
  if (!ENABLED) { console.log('[family] 钉钉通道已停用（家庭侧已无钉钉相关产品，不再连接钉钉）；恢复请设 FAMILY_DINGTALK=1'); return; }
  if (!LIVE) { console.log('[family] 钉钉凭据未配全或 DEMO_MODE=1，实时通道不启动（页面可手动粘贴）'); return; }
  if (stream.enabled) return;
  stream.enabled = true;
  connectOnce().catch(() => {});
}

// ── 解析规则（与家庭作业本 App / MCP Server 同一套，外加循环日程）──
const SUBJ = ['语文', '数学', '英语', '科学', '体育', '美术', '音乐', '信息'];
const FAMILY_KW = /大扫除|打扫|清洁|生日|聚会|派对|采购|购买|出游|秋游|研学|装备|运动会|大扫/;
const PARENT_KW = /签字|回执|家长|缴费|报名|校服|资料费/;
const WEEK_NUM = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '日': 0 };
const SPLIT = {
  '大扫除|打扫|清洁': [['dad', '擦窗、阳台与灯具'], ['mom', '厨房与卫生间深度清洁'], ['kid', '整理自己房间 + 倒垃圾']],
  '生日|聚会|派对': [['mom', '确定人数、订蛋糕与食材'], ['dad', '布置场地、拍照'], ['kid', '做贺卡 + 收拾玩具']],
  '采购|购买': [['mom', '列清单并比价'], ['dad', '线下采购与搬运'], ['kid', '选自己的一份 + 帮忙装袋']],
  '秋游|研学|出游|运动会': [['mom', '准备餐食与常用药'], ['dad', '检查交通与装备'], ['kid', '自己收拾书包']],
};
function pad(n) { return (n < 10 ? '0' : '') + n; }
function ymd(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
function dowOf(dateStr) { const d = new Date(dateStr + 'T00:00:00'); return d.getDay(); }

/** 行 → { date, subject, text, role, type, recurring }（date 或 recurring 必有其一） */
function parseLine(raw, base) {
  base = base || new Date();
  const ln = String(raw || '').replace(/^【[^】]*】/, '').trim();
  if (!ln) return null;
  let date = null, recurring = null;
    if (/每天|每日/.test(ln)) recurring = 'daily';
    else {
      const wk = ln.match(/每周([一二三四五六日])/);
      if (wk) recurring = 'weekly:' + WEEK_NUM[wk[1]];   // 2026-11-18 修复：原 WEEK_MAP 未定义，含"每周X"的行会 ReferenceError→/api/family/pull 500
    }
  if (!recurring) {
    const mo = ln.match(/每月(\d{1,2})[日号]/);
    if (mo) recurring = 'monthly:' + Number(mo[1]);
  }
  if (!recurring) {
    if (/今天/.test(ln)) date = ymd(base);
    else if (/明天/.test(ln)) date = ymd(new Date(base.getTime() + 86400000));
    else if (/后天/.test(ln)) date = ymd(new Date(base.getTime() + 2 * 86400000));
    else if (/本周内/.test(ln)) date = ymd(new Date(base.getTime() + 2 * 86400000));
    else if (/周末/.test(ln)) {
      const delta = (6 - base.getDay() + 7) % 7 || 7;   // 即将到来的周六
      date = ymd(new Date(base.getTime() + delta * 86400000));
    } else if (/下下周([一二三四五六日])/.test(ln)) {
      const want = WEEK_NUM[ln.match(/下下周([一二三四五六日])/)[1]];
      const delta = (((want - base.getDay() + 7) % 7) || 7) + 7;
      date = ymd(new Date(base.getTime() + delta * 86400000));
    } else if (/下周([一二三四五六日])/.test(ln)) {
      const want = WEEK_NUM[ln.match(/下周([一二三四五六日])/)[1]];
      const delta = ((want - base.getDay() + 7) % 7 || 7) + 7;
      date = ymd(new Date(base.getTime() + delta * 86400000));
    } else if (/周([一二三四五六日])/.test(ln)) {
      const want = WEEK_NUM[ln.match(/周([一二三四五六日])/)[1]];
      const delta = (want - base.getDay() + 7) % 7 || 7;
      date = ymd(new Date(base.getTime() + delta * 86400000));
    } else {
      const md = ln.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/) || ln.match(/(\d{1,2})\/(\d{1,2})/);
      if (md) {
        const y = base.getFullYear(), mm = Number(md[1]) - 1, dd = Number(md[2]);
        const d = new Date(y, mm, dd);
        if (d.getMonth() === mm) date = ymd(d);
      }
    }
  }
  if (!date && !recurring) return null;
  const subject = SUBJ.find(s => ln.indexOf(s) >= 0) || '其它';
  const body = ln.replace(/^\s*(今天|明天|后天|本周内|周末|下下周[一二三四五六日]|下周[一二三四五六日]|周[一二三四五六日]|每天|每日|每周[一二三四五六日]|每月\d{1,2}[日号]|\d{1,2}\s*月\s*\d{1,2}\s*[日号]|\d{1,2}\/\d{1,2})\s*/, '').trim();
  if (!body) return null;
  const when = recurring ? recurring : date;
  // 家庭任务 → 按模板拆三角色
  if (FAMILY_KW.test(body)) {
    const tpl = Object.keys(SPLIT).find(k => new RegExp(k).test(body));
    const parts = tpl ? SPLIT[tpl] : [['dad', body + '：对外协调部分'], ['mom', body + '：采购与安排部分'], ['kid', body + '：力所能及的部分']];
    return parts.map(p => ({ date, recurring, subject: '家庭任务', text: p[1], role: p[0], type: 'family' }));
  }
  const out = [{ date, recurring, subject, text: body, role: 'kid', type: 'homework' }];
  if (PARENT_KW.test(body)) out.push({ date, recurring, subject: '家长配合', text: '（配合）' + body, role: 'mom', type: 'family' });
  return out;
}

/** 多行文本 → 事件数组（未传日期语义的行默认今天） */
function parseText(text, base) {
  const out = [];
  for (const raw of String(text || '').split(/[\n;；]+/)) {
    const r = parseLine(raw, base);
    if (!r) continue;
    if (Array.isArray(r)) out.push(...r); else out.push(r);
  }
  return out;
}

// ── 放学时间门控 ──
function dismissalAt(group, dayBase) {
  const parts = String(group.dismissal || '17:30').split(':');
  const d = new Date(dayBase);
  d.setHours(Number(parts[0]) || 0, Number(parts[1]) || 0, 0, 0);
  return d.getTime();
}
function todayDismissal(group) { return dismissalAt(group, new Date()); }
function yesterdayDismissal(group) { const d = new Date(); d.setDate(d.getDate() - 1); return dismissalAt(group, d); }

/** 拉取：只取"今天放学时间之后推送"的作业；未放学返回 beforeDismissal + 昨日作业参考 */
function pullHomework(opts) {
  opts = opts || {};
  const now = Date.now();
  const onlyGroup = opts.group ? GROUP_MAP[opts.group] : null;
  const groups = onlyGroup ? [onlyGroup] : GROUPS;
  const items = [], waiting = [], yesterday = [];
  for (const g of groups) {
    const dis = todayDismissal(g);
    if (now < dis) {
      waiting.push({ group: g.id, label: g.label, dismissal: g.dismissal, waitMin: Math.ceil((dis - now) / 60000) });
      continue;
    }
    for (const m of store.messages) {
      if (m.groupId !== g.id || m.sentAt < dis) continue;
      const key = m.msgId + '|' + g.id;
      if (store.pulledMsgIds.indexOf(key) >= 0 && !opts.includePulled) continue;
      const parsed = parseText(m.text, new Date(m.sentAt));
      for (const p of parsed) {
        items.push({
          id: 'srv_' + (store.seq++), msgId: m.msgId, groupId: g.id, groupLabel: g.label,
          senderNick: m.senderNick, pushedAt: m.sentAt,
          date: p.date, recurring: p.recurring, subject: p.subject, text: p.text,
          role: p.role, type: p.type, done: false, source: 'dingtalk',
        });
      }
      store.pulledMsgIds.push(key);
      if (store.pulledMsgIds.length > 5000) store.pulledMsgIds = store.pulledMsgIds.slice(-2500);
    }
  }
  // 昨日作业参考（未放学时给页面显示"昨天的"）
  if (waiting.length) {
    const yStart = yesterdayDismissal(groups[0]);
    for (const m of store.messages) {
      const g = GROUP_MAP[m.groupId];
      if (!g) continue;
      if (m.sentAt < yesterdayDismissal(g) || m.sentAt >= todayDismissal(g)) continue;
      const parsed = parseText(m.text, new Date(m.sentAt));
      for (const p of parsed) {
        yesterday.push({ date: p.date, recurring: p.recurring, subject: p.subject, text: p.text, role: p.role, type: p.type, groupLabel: g.label });
      }
    }
  }
  // 拉到的条目落库（去重后）；再拉一次不会重复进日历
  const fresh = items.filter(it => !store.events.some(e => e.msgId === it.msgId && e.date === it.date && e.text === it.text));
  store.events.push(...fresh);
  store.lastPull = { at: now, items: fresh.length, waiting: waiting.length };
  saveStore();
  return {
    ok: true, pulledAt: now, items: fresh, total: items.length,
    beforeDismissal: waiting.length > 0, waiting,
    yesterday: yesterday.slice(0, 20),
    streamConnected: stream.connected,
    note: !LIVE ? (!ENABLED ? '钉钉通道已停用（家庭侧已无钉钉相关产品）；恢复请设 FAMILY_DINGTALK=1'
        : '钉钉凭据未配全（DEMO_MODE≠0），无法真实拉取；请检查 mcp-dingtalk/.env')
      : !stream.connected ? '实时通道未连接，稍候自动重连'
        : waiting.length && !fresh.length ? '还没放学，作业一般在放学后推送进群'
          : fresh.length ? '' : '已放学，但暂未收到新的群消息（确认机器人已被邀请进班级群）',
  };
}

// ── 日历管理 Agent ──
function agentParse(text) {
  const events = parseText(text);
  return events.map(p => ({
    id: 'ag_' + (store.seq++), date: p.date, recurring: p.recurring, subject: p.subject,
    text: p.text, role: p.role, type: p.type, done: false, source: 'agent',
  }));
}
function agentApply(text) {
  const understood = agentParse(text);
  store.events.push(...understood);
  saveStore();
  return { ok: true, understood, applied: understood.length, note: understood.length ? '' : '没理解出条目：请带上时间（今天/明天/周五/10月25日/每周三）' };
}
function markDone(id) {
  const e = store.events.find(x => x.id === id);
  if (e) { e.done = true; saveStore(); return { ok: true }; }
  return { ok: false, error: 'NOT_FOUND' };
}

// ── 状态 ──
function status() {
  const now = Date.now();
  return {
    ok: true, live: LIVE,
    liveReason: LIVE ? '' : (!ENABLED ? '已停用（家庭侧已无钉钉相关产品；恢复请设 FAMILY_DINGTALK=1）'
      : !APPKEY ? '未配置 AppKey' : !SECRET_OK ? 'Client Secret 不完整（含掩码）' : 'DEMO_MODE=1 演示模式'),
    stream: {
      enabled: stream.enabled, connected: stream.connected, since: stream.since,
      lastFrameAt: stream.lastFrameAt, lastMessageAt: stream.lastMessageAt,
      reconnects: stream.reconnects, lastError: stream.lastError,
    },
    serverNow: now,
    groups: GROUPS.map(g => {
      const dis = todayDismissal(g);
      const todayCount = store.messages.filter(m => m.groupId === g.id && m.sentAt >= dis).length;
      const last = store.messages.filter(m => m.groupId === g.id).sort((a, b) => b.sentAt - a.sentAt)[0];
      return {
        id: g.id, label: g.label, short: g.short, dismissal: g.dismissal,
        dismissalPassed: now >= dis, waitMin: Math.max(0, Math.ceil((dis - now) / 60000)),
        todayCount, lastMessageAt: last ? last.sentAt : 0,
      };
    }),
    messageTotal: store.messages.length, eventTotal: store.events.length,
    lastPull: store.lastPull,
  };
}

// ── 群名自动解析（填写钉钉里的群名 → 命中 openConversationId）──
// 两级匹配：① 配置里的 label/short（用户实测群名，立即可用）；
//          ② 钉钉真实群名（chat/get，需要 qyapi_chat_read 权限；开通后自动生效，30 分钟缓存）。
// 权限没开通时不影响 ①，只在状态里如实标注。
const titleCache = { at: 0, ok: false, err: '', needPerm: false };
async function refreshGroupTitles() {
  if (!LIVE) { titleCache.err = '凭据未配全'; return; }
  if (titleCache.at && Date.now() - titleCache.at < 30 * 60000) return;
  titleCache.at = Date.now();
  try {
    const tk = await accessToken();
    for (const g of GROUPS) {
      try {
        const r = await fetch('https://oapi.dingtalk.com/chat/get?access_token=' + encodeURIComponent(tk) + '&chatid=' + encodeURIComponent(g.id));
        const j = await r.json().catch(() => ({}));
        if (j.errcode) {
          titleCache.ok = false; titleCache.needPerm = j.errcode === 60011;
          titleCache.err = 'errcode=' + j.errcode + ' ' + String(j.errmsg || '').slice(0, 80);
          continue;
        }
        const title = (j.chatinfo && j.chatinfo.title) || j.title || '';
        if (title) { g.realTitle = String(title).slice(0, 80); titleCache.ok = true; titleCache.err = ''; titleCache.needPerm = false; }
      } catch (e) { titleCache.err = String(e && e.message || e).slice(0, 80); }
    }
  } catch (e) { titleCache.err = String(e && e.message || e).slice(0, 80); }
}
function normName(s) { return String(s || '').replace(/[\s（）()【】\[\]{}·:：\-—_]/g, '').toLowerCase(); }
function publicGroups() {
  return GROUPS.map(g => ({ id: g.id, label: g.label, short: g.short, dismissal: g.dismissal, realTitle: g.realTitle || '' }));
}
function resolveGroup(name) {
  const q = normName(name);
  if (!q) return { ok: false, error: 'EMPTY_NAME' };
  const scored = GROUPS.map(g => {
    const keys = [g.label, g.short, g.realTitle].filter(Boolean).map(normName);
    let score = 0;
    keys.forEach(k => {
      if (!k) return;
      if (k === q) score = Math.max(score, 100);
      else if (k.indexOf(q) >= 0 || q.indexOf(k) >= 0) score = Math.max(score, 60);
      else (k.match(/[\u4e00-\u9fa5A-Za-z0-9]{2,}/g) || []).forEach(t => {
        if (t.length >= 2 && (q.indexOf(t) >= 0 || t.indexOf(q) >= 0)) score = Math.max(score, 40);
      });
    });
    return { g, score };
  }).filter(x => x.score > 0).sort((a, b) => b.score - a.score);
  if (!scored.length) {
    return { ok: true, matched: null, candidates: publicGroups(), note: '没有匹配的班级群：请换用钉钉里的群名（或群名里的关键词）' };
  }
  if (scored.length === 1 || scored[0].score >= 100 || scored[0].score > scored[1].score + 20) {
    const g = scored[0].g;
    return { ok: true, matched: { id: g.id, label: g.realTitle || g.label, dismissal: g.dismissal, via: g.realTitle ? 'dingtalk' : 'config' }, candidates: publicGroups() };
  }
  return { ok: true, matched: null, ambiguous: true, candidates: publicGroups(), note: '匹配到多个群，请把群名写全一点' };
}

module.exports = {
  GROUPS, LIVE, startStream, status,
  pullHomework, agentApply, agentParse, markDone,
  resolveGroup, refreshGroupTitles, publicGroups, titleState: () => ({ ...titleCache }),
  parseText, parseLine,
  events: () => store.events.slice(),
  messages: () => store.messages.slice(-50),
  storeFile: STORE_FILE,
};
