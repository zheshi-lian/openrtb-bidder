'use strict';
/**
 * 家庭作业本 · qwenwork 真实数据源适配器
 * ---------------------------------------------------------------
 * 背景：真实班级作业已经由「家庭日历」(qwenwork) 接好钉钉并落库，
 *   其 GET {base}/api/data 返回 members/tasks。qwenwork 未放开 CORS，
 *   浏览器端（dellai.xyz）无法直接 fetch → 只能由本服务器做【服务端代理】。
 *
 * 职责：
 *   - 抓 {base}/api/data（带 1 分钟缓存 + 失败回退旧缓存，绝不让热路径崩）；
 *   - 把 qwen 的 members/tasks 映射成 dellai 家庭日历事件格式
 *     （字段与 family_dingtalk 对齐：id/date/subject/text/role/type/done/source…）；
 *   - 完成态在本地 store 记账（qwen 视为只读源，不回写）。
 *
 * 隐私：与 qwenwork 页本身一致（该数据源已是公开只读），仅返回结构化条目。
 */
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const BASE = String(process.env.QWENWORK_BASE || 'https://vs83k6ex.qwenwork.host').replace(/\/+$/, '');
const DONE_FILE = path.join(ROOT, 'data', 'family_qwenwork_done.json');

// ── 本地完成态记账（qwen 为只读源，勾选完成只存在本机）──
let doneLocal = {};
try {
  if (fs.existsSync(DONE_FILE)) doneLocal = JSON.parse(fs.readFileSync(DONE_FILE, 'utf8')) || {};
} catch (e) { doneLocal = {}; }
function saveDone() {
  try {
    const tmp = DONE_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(doneLocal));
    fs.renameSync(tmp, DONE_FILE);
  } catch (e) { /* 磁盘问题不崩 */ }
}

// ── 抓取 + 缓存 ──
const TTL = 60 * 1000; // 页面每 5 分钟自动刷新，1 分钟缓存足够
// 2026-10-28 多家庭：缓存按 base 分桶（默认源=站主家庭；绑定家庭各自一个桶）
const caches = new Map();   // base -> { at, data, err }
function bucket(base) {
  const key = base || BASE;
  if (!caches.has(key)) caches.set(key, { at: 0, data: null, err: '' });
  return caches.get(key);
}
async function fetchData(force, base) {
  const b = base || BASE;
  const cache = bucket(b);
  if (!force && cache.data && Date.now() - cache.at < TTL) return cache.data;
  try {
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 8000);
    const r = await fetch(b + '/api/data', { signal: ctrl.signal });
    clearTimeout(to);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    if (!j || typeof j !== 'object') throw new Error('bad json');
    cache.at = Date.now(); cache.data = j; cache.err = '';
    return j;
  } catch (e) {
    cache.err = String((e && e.message) || e).slice(0, 200);
    return cache.data; // 失败回退上一次成功缓存
  }
}

// ── 成员 → 角色 / 标签映射 ──
// qwen members: kind = child | parent | family；child 用学校名做 key（滨文中学=哥哥 / 钱江湾小学=妹妹）
function memberOf(members, key) { return (members || []).find(m => m.key === key) || null; }
function roleOf(key, members) {
  const m = memberOf(members, key);
  if (!m) return 'kid';
  if (m.kind === 'parent') return key === '爸爸' ? 'dad' : 'mom';
  if (m.kind === 'family') return 'all';
  return 'kid';
}
function labelOf(key, members) {
  const m = memberOf(members, key);
  if (!m) return String(key || '');
  const cls = m.class ? ' ' + m.class : '';
  return (m.label || key) + (m.class ? cls : '');   // "哥哥 · 滨文中学 九(6)班"
}

// ── tasks → 家庭日历事件 ──
function mapEvents(j) {
  const members = (j && j.members) || [];
  const out = [];
  for (const t of ((j && j.tasks) || [])) {
    const role = roleOf(t.child, members);
    const done = !!doneLocal[t.id] || !!t.done;
    // qwenwork 标题常自带"科目："前缀，与 subject 重复时剔掉，避免"数学：数学：…"
    let title = String(t.title || '');
    if (t.subject && new RegExp('^\\s*' + t.subject + '\\s*[：:]').test(title)) {
      title = title.replace(new RegExp('^\\s*' + t.subject + '\\s*[：:]\\s*'), '');
    }
    out.push({
      id: 'qw_' + t.id, qwId: t.id,
      date: t.date || null,
      startDate: t.startDate || null, endDate: t.endDate || null,   // 持续任务区间（假期作业）
      recurring: null,
      subject: t.subject || '其它',
      text: title,
      notes: t.notes || '',
      link: t.link || '',
      role,
      child: t.child || '',
      groupLabel: labelOf(t.child, members),
      type: role === 'kid' ? 'homework' : 'family',
      source: 'qwenwork',
      srcName: t.source || '',   // 钉钉班级群 / 钉钉班级通知
      done,
    });
  }
  return out;
}

// ── 对外接口（与 family_dingtalk 风格对齐，供路由层调用）──
async function status(opts) {
  const base = (opts && opts.base) || '';
  const j = await fetchData(false, base);
  const members = (j && j.members) || [];
  const tasks = (j && j.tasks) || [];
  const classes = members.filter(m => m.kind === 'child').map(m => ({
    key: m.key, label: m.label, short: m.short, school: m.school, class: m.class || '',
    color: m.color || '', bg: m.bg || '', device: m.device || '',
  }));
  return {
    ok: true, live: !!j, source: 'qwenwork', base: base || BASE, demo: !base,
    error: j ? '' : ('qwenwork 数据源不可达：' + (bucket(base).err || '未知')),
    family: (j && j.family) || '',
    classes,
    members,
    taskTotal: tasks.length,
    openCount: tasks.filter(t => !doneLocal[t.id] && !t.done).length,
    sources: [...new Set(tasks.map(t => t.source).filter(Boolean))],
  };
}

async function pull(opts) {
  opts = opts || {};
  const base = opts.base || '';
  const j = await fetchData(!!opts.force, base);
  if (!j) return { ok: false, error: 'qwenwork 数据源不可达：' + (bucket(base).err || '未知'), items: [] };
  let events = mapEvents(j);
  if (opts.child) events = events.filter(e => e.child === opts.child);
  return { ok: true, items: events, total: events.length, pulledAt: Date.now(), source: 'qwenwork', demo: !base };
}

async function events(opts) {
  const j = await fetchData(false, (opts && opts.base) || '');
  return j ? mapEvents(j) : [];
}

function markDone(id) {
  const qwId = String(id || '').replace(/^qw_/, '');
  if (!qwId) return { ok: false, error: 'EMPTY_ID' };
  doneLocal[qwId] = Date.now();
  saveDone();
  return { ok: true };
}

module.exports = { BASE, status, pull, events, markDone, mapEvents, fetchData };
