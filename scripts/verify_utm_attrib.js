const mysql = require('mysql2/promise');
const BASE = 'http://localhost:8080';
const pool = mysql.createPool({ host: '127.0.0.1', user: 'test', password: 'test@fftime', database: 'zhuque' });
let pass = 0, fail = 0;
function ok(n, c, extra) { c ? pass++ : fail++; console.log((c ? 'PASS ' : 'FAIL ') + n + (extra ? ' | ' + extra : '')); }

(async () => {
  // ---------- A. 表结构 ----------
  const [ac] = await pool.query("SHOW COLUMNS FROM accounts LIKE 'reg\\_%'");
  const acNames = ac.map(x => x.Field).sort();
  ok('A1 accounts 有 8 个 reg_* 列（5 UTM + landing/ref/ts）', acNames.length === 8, acNames.join(','));
  const [ae] = await pool.query("SHOW COLUMNS FROM app_event LIKE 'utm\\_%'");
  ok('A2 app_event 有 5 个 utm_* 列', ae.length === 5, ae.map(x => x.Field).join(','));
  const [al] = await pool.query("SHOW COLUMNS FROM app_event LIKE 'landing'");
  ok('A3 app_event 有 landing 列', al.length === 1);

  // ---------- B/C. AI 工具与流式（SKIP_LLM=1 跳过：要真调模型，慢且消耗额度）----------
  if (process.env.SKIP_LLM === '1') {
    console.log('（SKIP_LLM=1：跳过 AI 工具与流式段）');
    console.log(`\n==== ${pass} PASS / ${fail} FAIL ====`);
    await pool.end();
    process.exit(fail ? 1 : 0);
  }
  const h = await (await fetch(BASE + '/api/ai-tool/health')).json();
  ok('B1 tarot 支持 deep（不再被静默降级）', JSON.stringify(h.modes.tarot) === '["overview","deep"]', JSON.stringify(h.modes.tarot));
  ok('B2 health 报告流式可用', !!(h.stream && h.stream.supported), JSON.stringify(h.stream));

  // ---------- C. 流式 ----------
  const t0 = Date.now();
  const r = await fetch(BASE + '/api/ai-tool', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ stream: 1, tool: 'tarot', mode: 'deep', spread: 'three',
      // 缓存键只含 tool/mode/cards/spread/question（不含随机字段）→ 必须靠 question 破缓存
      cards: [{ name: '愚人', reversed: false }, { name: '太阳', reversed: true }, { name: '世界', reversed: false }], question: '工作变动 ' + Date.now() })
  });
  const ct = r.headers.get('content-type') || '';
  ok('C1 返回 SSE', ct.indexOf('text/event-stream') >= 0, ct);
  const rd = r.body.getReader(); const dec = new TextDecoder();
  let buf = '', first = 0, deltas = 0, done = null, text = '';
  for (;;) {
    const { done: dn, value } = await rd.read(); if (dn) break;
    buf += dec.decode(value, { stream: true });
    let i; while ((i = buf.indexOf('\n\n')) >= 0) {
      const raw = buf.slice(0, i).trim(); buf = buf.slice(i + 2);
      if (!raw.startsWith('data:')) continue;
      let j = null; try { j = JSON.parse(raw.slice(5).trim()); } catch (e) { continue; }
      if (j.type === 'delta') { deltas++; if (!first) first = Date.now() - t0; text += j.text || ''; }
      else if (j.type === 'done') done = j;
    }
  }
  ok('C2 收到多个增量', deltas > 3, 'deltas=' + deltas);
  ok('C3 收到 done 且 mode=deep', !!(done && done.mode === 'deep'), 'mode=' + (done && done.mode));
  ok('C4 首字早于总耗时', first > 0 && first < (Date.now() - t0), `首字 ${first}ms / 总 ${Date.now() - t0}ms`);
  ok('C5 深度报告字数 > 概览（配额不再被思维链吃光）', String(done && done.result || '').length > 400, (done ? String(done.result).length : 0) + ' 字');
  ok('C6 source=llm', done && done.source === 'llm', done && done.source);

  // homework 不流式
  const r2 = await fetch(BASE + '/api/ai-tool', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ stream: 1, tool: 'homework', mode: 'overview', content: '明天 数学练习册P32' }) });
  ok('C7 homework 回落普通 JSON', (r2.headers.get('content-type') || '').indexOf('application/json') >= 0);

  // ---------- D. 埋点 UTM 落库 ----------
  const cfg = await (await fetch(BASE + '/api/apps/telemetry/config?domain=dellai.xyz&app=home')).json();
  ok('D1 拿到 publishable_key', !!cfg.publishable_key, String(cfg.publishable_key || '').slice(0, 8));
  const tag = 'verify_' + Date.now();
  const sid = 's_verify_' + tag;
  await pool.query("DELETE FROM app_event WHERE sid=?", [sid]);
  const ev = await (await fetch(BASE + '/api/apps/telemetry/events', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      key: cfg.publishable_key, app: 'home', sid: sid,
      utm: { utm_source: 'xiaohongshu', utm_medium: 'social', utm_campaign: 'verify_' + tag, utm_content: 'crea-01' },
      landing: '/tool/tarot.html', ft_ref: 'https://www.xiaohongshu.com/', ft_ts: Date.now(),
      events: [{ event: 'page_view', path: '/home.html', ref: '', props: {} }, { event: 'signup', path: '/register.html', ref: '', props: { role: 'advertiser' } }]
    })
  })).json();
  ok('D2 批量上报受理', ev.ok && ev.accepted === 2, JSON.stringify(ev));
  const [rows] = await pool.query("SELECT event,utm_source,utm_medium,utm_campaign,utm_content,landing FROM app_event WHERE sid=? ORDER BY id", [sid]);
  ok('D3 落库 2 条', rows.length === 2, 'n=' + rows.length);
  ok('D4 UTM 落库正确', rows.length === 2 && rows.every(x => x.utm_source === 'xiaohongshu' && x.utm_medium === 'social' && x.utm_content === 'crea-01'), JSON.stringify(rows[0] || {}));
  ok('D5 landing 落库', rows.length === 2 && rows[0].landing === '/tool/tarot.html', rows[0] && rows[0].landing);

  // ---------- E. 注册带来源 ----------
  const mail = 'utmtest_' + Date.now() + '@demo.dev';
  const ft = { utm: { utm_source: 'baidu', utm_medium: 'cpc', utm_campaign: 'brand-2026q4', utm_term: '广告平台', utm_content: 'c2' }, landing: '/home.html', ref: 'https://www.baidu.com/', ts: Date.now() };
  const rr = await (await fetch(BASE + '/api/signup/advertiser', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: mail, password: 'Test@2026pass', advertiser: 'UTM验证主体', display: 'UTM验证主体', first_touch: ft })
  })).json();
  ok('E1 广告主注册成功', !!rr.ok, rr.error || '');
  const [[a]] = await pool.query("SELECT reg_utm_source,reg_utm_medium,reg_utm_campaign,reg_utm_term,reg_utm_content,reg_landing,reg_ref FROM accounts WHERE username=? AND type='advertiser'", [mail]);
  ok('E2 注册来源落库', !!a && a.reg_utm_source === 'baidu' && a.reg_utm_campaign === 'brand-2026q4' && a.reg_utm_term === '广告平台', JSON.stringify(a || {}));
  ok('E3 landing/ref 落库', !!a && a.reg_landing === '/home.html' && a.reg_ref === 'https://www.baidu.com/');

  // 无来源时不污染
  const mail2 = 'utmtest2_' + Date.now() + '@demo.dev';
  await (await fetch(BASE + '/api/signup/advertiser', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: mail2, password: 'Test@2026pass', advertiser: 'UTM空来源主体' }) })).json();
  const [[b]] = await pool.query("SELECT reg_utm_source FROM accounts WHERE username=?", [mail2]);
  ok('E4 无来源时为空串不误填', !!b && b.reg_utm_source === '', JSON.stringify(b || {}));

  // 清理
  await pool.query("DELETE FROM accounts WHERE username IN (?,?)", [mail, mail2]);
  await pool.query("DELETE FROM adv_balance WHERE advertiser IN (?,?)", ['UTM验证主体', 'UTM空来源主体']).catch(() => {});
  await pool.query("DELETE FROM advertiser_profile WHERE advertiser IN (?,?)", ['UTM验证主体', 'UTM空来源主体']).catch(() => {});
  await pool.query("DELETE FROM app_event WHERE sid=?", [sid]);
  console.log('（测试账号与事件已清理）');

  console.log(`\n==== ${pass} PASS / ${fail} FAIL ====`);
  await pool.end();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(2); });
