/* 带权实测 /api/family/*（token 来自 .rtb_secret） */
const fs = require('fs');
const TOKEN = JSON.parse(fs.readFileSync(__dirname + '/.rtb_secret', 'utf8')).ADMIN_TOKEN;
const H = { 'Content-Type': 'application/json', 'x-admin-token': TOKEN };
const B = 'http://127.0.0.1:8080';
(async () => {
  const env = await (await fetch(B + '/api/env')).json();
  console.log('env:', JSON.stringify({ platform_mode: env.platform_mode, is_prod: env.is_prod, sim: env.external_dsp_sim_enabled }));

  const anon = await fetch(B + '/api/family/status');
  console.log('匿名 status:', anon.status, anon.status === 401 ? '（已正确拦截，家庭数据不裸奔）' : '异常！');

  const st = await (await fetch(B + '/api/family/status', { headers: H })).json();
  console.log('status:', JSON.stringify({
    live: st.live, liveReason: st.liveReason,
    stream: { connected: st.stream.connected, lastError: st.stream.lastError, reconnects: st.stream.reconnects },
    groups: (st.groups || []).map(g => ({ label: g.label, dismissal: g.dismissal, passed: g.dismissalPassed, waitMin: g.waitMin, today: g.todayCount })),
    messageTotal: st.messageTotal, eventTotal: st.eventTotal,
  }, null, 1));

  const pull = await (await fetch(B + '/api/family/pull', { method: 'POST', headers: H, body: '{}' })).json();
  console.log('pull:', JSON.stringify({ ok: pull.ok, items: (pull.items || []).length, beforeDismissal: pull.beforeDismissal, waiting: pull.waiting, streamConnected: pull.streamConnected, note: pull.note }, null, 1));

  const r1 = await (await fetch(B + '/api/family/resolve', { method: 'POST', headers: H, body: JSON.stringify({ name: '2024级6班(906)' }) })).json();
  console.log('resolve「2024级6班(906)」:', JSON.stringify({ matched: r1.matched, ambiguous: r1.ambiguous }));
  const r2 = await (await fetch(B + '/api/family/resolve', { method: 'POST', headers: H, body: JSON.stringify({ name: '钱江湾' }) })).json();
  console.log('resolve「钱江湾」:', JSON.stringify({ matched: r2.matched, ambiguous: r2.ambiguous, candidates: (r2.candidates || []).map(c => c.label) }));
  const r3 = await (await fetch(B + '/api/family/resolve', { method: 'POST', headers: H, body: JSON.stringify({ name: '滨文中学' }) })).json();
  console.log('resolve「滨文中学」（应歧义）:', JSON.stringify({ matched: r3.matched, ambiguous: r3.ambiguous, candidates: (r3.candidates || []).map(c => c.label) }));
  const r4 = await (await fetch(B + '/api/family/resolve', { method: 'POST', headers: H, body: JSON.stringify({ name: '不存在的群xyz' }) })).json();
  console.log('resolve「不存在」:', JSON.stringify({ matched: r4.matched, note: r4.note }));

  const ag = await (await fetch(B + '/api/family/agent', { method: 'POST', headers: H, body: JSON.stringify({ text: '明天 数学练习册P32，家长签字', apply: false }) })).json();
  console.log('agent(dry)：', JSON.stringify(ag.understood, null, 1));
  const ag2 = await (await fetch(B + '/api/family/agent', { method: 'POST', headers: H, body: JSON.stringify({ text: '每周三 英语日听；周末家庭大扫除', apply: false }) })).json();
  console.log('agent(dry)循环+家庭：', JSON.stringify(ag2.understood.map(e => ({ when: e.recurring || e.date, role: e.role, subject: e.subject, text: e.text }))));
})().catch(e => console.error('FATAL', e));
