// 2026-10-26 回执：拍卖级幂等 / 填充率口径 / 逐笔对账 / 原生位占位符
// 用法：node scripts/verify_auction_idem.js
// 只读为主；临时计划/创意用完即删（测试链路 is_test=1，零金额记账）。
const fs = require('fs');
const path = require('path');
process.env.NODE_ENV = process.env.NODE_ENV || 'development';
for (const line of fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (!m || line.trim().startsWith('#')) continue;
  if (process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const mysql = require('mysql2/promise');
const security = require('../security');

const BASE = 'http://127.0.0.1:8080';
let AU = process.env.QA_AU || '';          // 原生位 ad_unit_id（默认从库里自动取，清库重建后不必改脚本）
let P = 0, F = 0;
const ok = (n, c, x) => { if (c) { P++; console.log('  PASS  ' + n + (x ? '  | ' + x : '')); } else { F++; console.log('  FAIL  ' + n + (x ? '  | ' + x : '')); } };
const rowsOf = (r) => (Array.isArray(r) ? r[0] : r);

(async () => {
  const db = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 4 });
  const q = async (sql, a) => rowsOf(await db.query(sql, a || []));
  if (!AU) {
    // 取「近 7 天有成交」的 native 版位——没有需求的长尾版位会让幂等用例空跑成假失败
    const [u] = await q("SELECT u.ad_unit_id, COUNT(w.id) n FROM ad_units u LEFT JOIN bid_win_log w ON w.ad_unit_id=u.ad_unit_id AND w.created_at>NOW()-INTERVAL 7 DAY WHERE u.publisher='dellai.xyz' AND u.format='native' AND u.status=1 GROUP BY u.ad_unit_id ORDER BY n DESC LIMIT 1");
    if (!u) throw new Error('库里没有可用的 native 版位，请先建版位或用 QA_AU 指定');
    AU = u.ad_unit_id;
  }
  console.log('[ad unit] ' + AU);

  const [pub] = await q("SELECT id,username,type,scope,role FROM accounts WHERE type='publisher' AND (scope='dellai.xyz' OR username='lihuan_3920@163.com') LIMIT 1");
  const [adv] = await q("SELECT id,username,type,scope,role FROM accounts WHERE type='advertiser' AND username='14363238@qq.com' LIMIT 1");
  const [adm] = await q("SELECT id,username,type,scope,role FROM accounts WHERE type='admin' LIMIT 1");
  if (!pub || !adv || !adm) throw new Error('缺少 publisher/advertiser/admin 账号样本');
  const PUB_T = security.issueToken(pub), ADV_T = security.issueToken(adv), ADMIN_T = security.issueToken(adm);

  const bid = async (reqId, cat, opts) => {
    const o = opts || {};
    const body = {
      id: reqId,
      ...(o.test ? { ext: { test: true } } : {}),
      site: { domain: 'dellai.xyz', page: 'https://dellai.xyz/tool/writing-assistant.html', keywords: 'tools' },
      imp: [{ id: 'imp-' + reqId, tagid: AU, bidfloor: 0, ext: Object.assign({ cat: cat || 'tools', ad_type: 'native' }, o.imp || {}) }],
      device: { ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36', ip: '223.104.3.11', os: 'Windows', w: 1440, h: 900, geo: { country: 'CN' }, devicetype: 2 },
    };
    const headers = { 'Content-Type': 'application/json', 'X-Forwarded-For': '223.104.3.11' };
    // 验证脚本一律声明“测试写入”（2026-11-18）：否则 /ssp/bid 会写出 is_test=0 的胜出行，
    // 把自测数据混进"真实回流"（历史 4321 行就是这么积出来的，见 tag_legacy_wins 墓碑）。
    headers['x-test-write'] = '1';
    // 沙箱（仅自有 DSP / 仅 is_test=1 计划可胜出）只在本用例显式要求时才开：
    // 开了就只剩 no-bid，断言“同一请求两次成交同一价”就无从谈起。
    if (o.test) headers['x-test-mode'] = '1';
    const r = await fetch(BASE + '/ssp/bid', { method: 'POST', headers, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    const seat = j.seatbid && j.seatbid[0];
    return { status: r.status, j, bid: (seat && seat.bid && seat.bid[0]) || null, seat };
  };

  // ── ① 同一 req_id 连发两次：只成交一次、只扣一次、只分成一次 ──
  // 注意前缀：服务端把 qa-/demo_/probe_/walk/test- 开头的 req_id 判为「合成流量 → 测试链路」
  // （零金额记账、不计媒体分成）。本段要验证的是真实记账链路，必须用普通前缀，
  // 否则「扣费=应收 / 计提 1 笔分成 / 对账 OK」永远测不到（会把正确行为误判成失败）。
  console.log('\n=== ① 拍卖级幂等（同一 req_id 重试）===');
  const reqA = 'auction-' + Date.now();
  const b1 = await bid(reqA);
  const b2 = await bid(reqA);
  await new Promise(r => setTimeout(r, 1500));
  ok('第 1 次竞价有填充', !!b1.bid, b1.bid ? ('cid=' + ((b1.bid.ext && b1.bid.ext.cid) || b1.bid.cid) + ' adm_type=' + (b1.bid.ext && b1.bid.ext.adm_type)) : JSON.stringify(b1.j).slice(0, 200));
  ok('第 2 次（重放）仍返回广告但不重复计费', !!b2.bid && b2.bid.ext && b2.bid.ext.dup_auction === true, b2.bid ? ('dup_auction=' + (b2.bid.ext && b2.bid.ext.dup_auction)) : JSON.stringify(b2.j).slice(0, 160));
  const winsA = await q('SELECT billable,COUNT(*) n,COALESCE(SUM(price_micros),0) s FROM bid_win_log WHERE req_id=? GROUP BY billable', [reqA]);
  const bill = (winsA.find(x => Number(x.billable) === 1) || { n: 0 });
  const nonbill = (winsA.find(x => Number(x.billable) === 0) || { n: 0 });
  ok('胜出行：可计费 1 条、重放留痕 1 条', Number(bill.n) === 1 && Number(nonbill.n) === 1, JSON.stringify(winsA));
  const ledA = await q('SELECT COUNT(*) n,COALESCE(SUM(charge_micros),0) s FROM adv_ledger WHERE req_id=? AND billable=1 AND insufficient=0', [reqA]);
  ok('扣费：仅 1 笔，金额=单次曝光应收', Number(ledA[0].n) === 1 && Number(ledA[0].s) === Number(bill.s), JSON.stringify(ledA[0]) + ' vs win=' + bill.s);
  const payA = await q("SELECT COUNT(*) n,COALESCE(SUM(amount_micros),0) s FROM billing_txn WHERE kind='ACCRUE' AND ref=?", ['WIN:' + reqA]);
  ok('媒体分成：仅计提 1 笔', Number(payA[0].n) === 1, JSON.stringify(payA[0]));

  // ── ② 换一个 req_id：正常成交并扣费（幂等不能把正常刷新一起拦掉）──
  console.log('\n=== ② 新 req_id 正常成交 ===');
  const reqB = 'auction2-' + Date.now();
  const b3 = await bid(reqB);
  await new Promise(r => setTimeout(r, 1500));
  ok('新请求有填充且未被判重放', !!b3.bid && !(b3.bid.ext && b3.bid.ext.dup_auction), b3.bid ? ('dup=' + (b3.bid.ext && b3.bid.ext.dup_auction)) : JSON.stringify(b3.j).slice(0, 160));
  const winB = await q('SELECT COUNT(*) n FROM bid_win_log WHERE req_id=? AND billable=1', [reqB]);
  ok('新请求产生 1 条可计费胜出', Number(winB[0].n) === 1, JSON.stringify(winB[0]));

  // ── ②b 测试链路同样按拍卖幂等（此前不占位 → 同一 req_id 会二次成交、写出两条账本）──
  console.log('\n=== ②b 测试链路幂等（合成流量前缀）===');
  const reqT = 'qa-idem-' + Date.now();
  const t1 = await bid(reqT, null, { test: true });
  const t2 = await bid(reqT, null, { test: true });
  await new Promise(r => setTimeout(r, 1200));
  const winT = await q('SELECT billable,is_test,COUNT(*) n FROM bid_win_log WHERE req_id=? GROUP BY billable,is_test', [reqT]);
  const ledT = await q('SELECT COUNT(*) n,COALESCE(SUM(charge_micros),0) s FROM adv_ledger WHERE req_id=?', [reqT]);
  ok('测试链路：第 2 次仍返回广告且标 dup_auction', !!t2.bid && !!(t2.bid.ext && t2.bid.ext.dup_auction), t2.bid ? ('dup=' + (t2.bid.ext && t2.bid.ext.dup_auction)) : JSON.stringify(t2.j).slice(0, 140));
  ok('测试链路：胜出行落库并标 is_test=1（1 条可计费 + 1 条重放）',
    winT.length === 2 && winT.every(x => Number(x.is_test) === 1) && winT.some(x => Number(x.billable) === 1) && winT.some(x => Number(x.billable) === 0),
    JSON.stringify(winT));
  ok('测试链路：同一场拍卖只写 1 条账本（零金额，不进生产口径）', Number(ledT[0].n) === 1 && Number(ledT[0].s) === 0, JSON.stringify(ledT[0]));

  // ── ③ 填充率口径：按 req_id 去重、封顶 100%、异常自曝 ──
  console.log('\n=== ③ 填充率口径 ===');
  const fr = await (await fetch(BASE + '/api/reports/fillrate?hours=24', { headers: { Authorization: 'Bearer ' + PUB_T } })).json();
  const unit = (fr.by_ad_unit || []).find(x => x.ad_unit_id === AU) || null;
  ok('填充率接口可达且有该版位', !!unit, unit ? JSON.stringify(unit) : JSON.stringify(fr).slice(0, 200));
  ok('版位填充率 ≤ 100% 且带真实比值', !!unit && unit.fill_rate != null && unit.fill_rate <= 1 && unit.fill_rate_raw != null, unit ? ('fill=' + unit.fill_rate + ' raw=' + unit.fill_rate_raw + ' req=' + unit.requests + ' win=' + unit.wins) : '');
  ok('汇总填充率 ≤ 100%', fr.summary && fr.summary.fill_rate != null && fr.summary.fill_rate <= 1, fr.summary ? JSON.stringify({ fill: fr.summary.fill_rate, raw: fr.summary.fill_rate_raw, req: fr.summary.requests, win: fr.summary.wins }) : '');
  const sq = await (await fetch(BASE + '/api/reports/supply-quality', { headers: { Authorization: 'Bearer ' + PUB_T } })).json();
  const sqUnit = (Array.isArray(sq) ? sq : []).find(x => x.ad_unit_id === AU);
  ok('供给质量报表同口径（≤100% 且分母去重）', !!sqUnit && sqUnit.fill_rate != null && sqUnit.fill_rate <= 1, sqUnit ? JSON.stringify(sqUnit) : JSON.stringify(sq).slice(0, 160));

  // ── ④ 逐笔三方对账：每一笔胜出都能对上扣费与分成 ──
  console.log('\n=== ④ 逐笔三方对账 ===');
  // nocache=1：报表端点有 60s 响应缓存，刚成交的这笔必须回源才能立刻对账
  const linesResp = await (await fetch(BASE + '/api/reports/reconciliation/lines?days=1&limit=200&nocache=1', { headers: { Authorization: 'Bearer ' + ADMIN_T } })).json();
  ok('逐笔对账接口可达', linesResp.ok === true && Array.isArray(linesResp.rows), JSON.stringify(linesResp.summary || {}).slice(0, 240));
  const rowA = (linesResp.rows || []).find(x => x.req_id === reqA && x.status === 'OK');
  ok('本场拍卖：胜出=扣费=应收，且分成符合费率', !!rowA && rowA.served_micros === rowA.charged_micros && rowA.payout_micros === rowA.expected_payout_micros,
    rowA ? JSON.stringify({ served: rowA.served_micros, charged: rowA.charged_micros, payout: rowA.payout_micros, expect: rowA.expected_payout_micros, status: rowA.status }) : '未找到 OK 行');
  const dupRow = (linesResp.rows || []).find(x => x.req_id === reqA && /REPLAY_ROW/.test(x.status));
  ok('重放行被标 REPLAY_ROW 且不计费', !!dupRow && dupRow.charged_micros === 0, dupRow ? dupRow.status : 'missing');

  // ── ⑤ 原生位：文本素材不得再降级成「赞助推广 #id」占位符 ──
  console.log('\n=== ⑤ 原生位文本素材 ===');
  const tag = 'qa' + Date.now().toString().slice(-7);
  // 竞价候选要求广告主在 adv_balance 有余额（服务商快照按此过滤）——给 QA 账号一笔测试余额，结束回收
  await db.query("INSERT INTO adv_balance (advertiser,balance_micros) VALUES ('QA_ENGINE',10000000) ON DUPLICATE KEY UPDATE balance_micros=balance_micros+0").catch(() => {});
  const [insC] = await db.query(
    "INSERT INTO adv_campaign (name,advertiser,budget_micros,country,app_category,creative_html,landing_url,target_cpm_micros,intent_tags,status,review_status,is_test) VALUES (?,?,?,?,?,?,?,?,?,1,'approved',1)",
    ['QA-原生文本-' + tag, 'QA_ENGINE', 50000000, 'CN', 'qa-native-copy', '', 'https://dellai.xyz/free-tools.html', 40000000, 'qa-native-copy']);
  const cidText = insC.insertId;
  const [insCr] = await db.query(
    "INSERT INTO creatives (campaign_id,title,type,content,format,creative_status,landing_url) VALUES (?,?,?,?,?,?,?)",
    [cidText, '3 秒生成初稿', 'html', '写作助手把大纲直接变成可用初稿，免费不限次。', 'any', 'approved', 'https://dellai.xyz/free-tools.html']);
  await db.query('INSERT INTO campaign_creative (campaign_id,creative_id) VALUES (?,?)', [cidText, insCr.insertId]);
  await new Promise(r => setTimeout(r, 4200));   // 等候选池快照（CAMPAIGN_SNAPSHOT_MS=3000）刷新
  const bText = await bid('qa-native-' + tag, 'qa-native-copy', { test: true });
  const natAdm = (() => { try { return JSON.parse(bText.bid.adm || '{}'); } catch (e) { return {}; } })();
  ok('文本素材被渲染为原生 JSON（非占位模板）', !!bText.bid && bText.bid.ext && bText.bid.ext.adm_type === 'native_json', bText.bid ? ('adm_type=' + bText.bid.ext.adm_type + ' crid=' + bText.bid.crid) : JSON.stringify(bText.j).slice(0, 200));
  ok('原生标题/正文来自广告主素材', natAdm.title === '3 秒生成初稿' && /初稿/.test(natAdm.body || ''), JSON.stringify(natAdm).slice(0, 200));
  ok('响应中不再出现「赞助推广 #」占位标题', String(bText.bid && bText.bid.adm || '').indexOf('赞助推广') < 0, '');

  // ── ⑥ 无可渲染素材：no-bid，不写胜出、不扣费 ──
  console.log('\n=== ⑥ 无素材不成交 ===');
  // is_test=1：本段请求带测试头（测试链路只取 is_test=1 的候选），否则该计划连参竞机会都没有，
  // 候选层 creative_empty_precheck 根本不会执行 → 诊断计数器不会 +1（会把正确行为误判成失败）。
  const [insE] = await db.query(
    "INSERT INTO adv_campaign (name,advertiser,budget_micros,country,app_category,creative_html,landing_url,target_cpm_micros,intent_tags,status,review_status,is_test) VALUES (?,?,?,?,?,?,?,?,?,1,'approved',1)",
    ['QA-无文案-' + tag, 'QA_ENGINE', 50000000, 'CN', 'qa-native-empty', '', 'https://dellai.xyz/free-tools.html', 50000000, 'qa-native-empty']);
  const cidEmpty = insE.insertId;
  // 内容非空（避开候选层的 CREATIVE_EMPTY 预检）但标题/正文都是占位：creativeCopy() 判 null → 胜出层 no-bid
  const [insEmptyCr] = await db.query(
    "INSERT INTO creatives (campaign_id,title,type,content,format,creative_status) VALUES (?,?,?,?,?,?)",
    [cidEmpty, '赞助推广 #999', 'html', 'x', 'native', 'approved']);
  await db.query('INSERT INTO campaign_creative (campaign_id,creative_id) VALUES (?,?)', [cidEmpty, insEmptyCr.insertId]);
  await new Promise(r => setTimeout(r, 4200));
  const reqE = 'qa-empty-' + tag;
  // 未填充诊断基线：库里还有 app_category='all' 的平台自营计划会兜底填充（非缺陷），
  // 因此不能断言整场 no-bid；改为断言「这个无文案计划被拦下且一分钱没扣」+ 诊断原因可查。
  const diag = async () => {
    const r = await (await fetch(BASE + '/api/reports/publisher?domain=dellai.xyz&nocache=1', { headers: { Authorization: 'Bearer ' + ADMIN_T } })).json();
    const nf = r.no_fill || {};
    const hit = (nf.reasons || []).find(x => x.reason === 'creative_empty_precheck');
    return Number(hit && hit.n) || 0;
  };
  const diagBefore = await diag();
  const bEmpty = await bid(reqE, 'qa-native-empty');
  await new Promise(r => setTimeout(r, 900));
  const diagAfter = await diag();
  ok('无文案计划被拦下（未填充诊断 +1 条 creative_empty_precheck）', diagAfter > diagBefore, 'before=' + diagBefore + ' after=' + diagAfter);
  ok('无文案计划没有胜出（兜底填充来自自营计划，不是它）', await q('SELECT COUNT(*) n FROM bid_win_log WHERE campaign_id=?', [cidEmpty]).then(r => Number(r[0].n) === 0), 'cid=' + cidEmpty + ' bid.cid=' + (bEmpty.bid && bEmpty.bid.ext && bEmpty.bid.ext.cid));
  // 两处都可能拦下：候选层 CREATIVE_EMPTY（连参竞机会都不给）或胜出层 NO_RENDERABLE_CREATIVE（已胜出但不计费）
  const emptyReasons = JSON.stringify(bEmpty.j.ext || {});
  // 若整场确实 no-bid（没有兜底计划），响应必须给出原因码；有兜底填充则以上一条诊断断言为准。
  ok('给出可诊断原因（响应 ext 或未填充诊断）',
    /CREATIVE_EMPTY|NO_RENDERABLE_CREATIVE/.test(emptyReasons) || diagAfter > diagBefore, emptyReasons.slice(0, 220));
  // 按 campaign_id 断言：同一场请求可能由自营兜底计划合法成交（那是另一笔，不是无文案计划的）
  const winE = await q('SELECT COUNT(*) n FROM bid_win_log WHERE req_id=? AND campaign_id=?', [reqE, cidEmpty]);
  const ledE = await q('SELECT COUNT(*) n FROM adv_ledger WHERE req_id=? AND campaign_id=?', [reqE, cidEmpty]);
  ok('不写胜出、不扣费', Number(winE[0].n) === 0 && Number(ledE[0].n) === 0, 'win=' + winE[0].n + ' ledger=' + ledE[0].n);

  // ── 清理临时数据 ──
  await db.query('DELETE FROM campaign_creative WHERE campaign_id IN (?,?)', [cidText, cidEmpty]).catch(() => {});
  await db.query('DELETE FROM creatives WHERE campaign_id IN (?,?)', [cidText, cidEmpty]).catch(() => {});
  await db.query('DELETE FROM adv_campaign WHERE id IN (?,?)', [cidText, cidEmpty]).catch(() => {});
  await db.query("DELETE FROM adv_balance WHERE advertiser='QA_ENGINE'").catch(() => {});
  await db.query('DELETE FROM auction_claim WHERE req_id IN (?,?,?,?,?)', [reqA, reqB, reqT, 'qa-native-' + tag, reqE]).catch(() => {});

  console.log('\n===== ' + P + ' PASS / ' + F + ' FAIL =====');
  await db.end();
  process.exit(F ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(2); });
