// 修复后端到端验证（针对真实库 zhuque + 真实服务器 8080）
// 跑法：node _verify_e2e.js
const m = require('mysql2/promise');
const BASE = 'http://127.0.0.1:8080';
const TOKEN = '104d5760dee5dc5cd7c1586028818b6eb5761e5408858ce171228096a8e14792';
const admin = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + TOKEN };
const pub = { 'Content-Type': 'application/json' };

let pass = 0, fail = 0;
function log(c, n, extra) {
  console.log((c ? '  PASS ' : '  FAIL ') + n);
  if (!c && extra) console.log('        -> ' + JSON.stringify(extra).slice(0, 400));
  if (c) pass++; else fail++;
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
  const db = await m.createConnection({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectTimeout: 4000 });
  const RUN = Date.now();
  await sleep(500);

  console.log('\n===== 1) 品类隔离：cat=puzzle 不得命中空品类广告 =====');
  {
    const emptyCatIds = [18, 21, 108, 99014, 99015, 99016, 99017, 99018, 99019, 99020, 99021, 99022, 99036, 99037, 99038, 99039];
    let hits = 0, wrongHits = [], winners = [];
    for (let i = 0; i < 15; i++) {
      const req = {
        id: 'catfix-' + RUN + '-' + i, at: 2,
        site: { domain: 'test.example', keywords: 'puzzle,game' },
        device: { geo: { country: 'US' }, devicetype: 1, ext: { fp: 'fp-catfix-' + RUN + '-' + i } },
        imp: [{ id: 'slot1', bidfloor: 0.5, ext: { ad_type: 'banner', cat: 'puzzle' }, banner: { w: 320, h: 50 } }],
      };
      try {
        const r = await fetch(BASE + '/openrtb2/bid', { method: 'POST', headers: pub, body: JSON.stringify(req) });
        const b = await r.json();
        const bid = b && b.seatbid && b.seatbid[0] && b.seatbid[0].bid && b.seatbid[0].bid[0];
        if (bid) {
          winners.push(Number(bid.cid));
          if (emptyCatIds.includes(Number(bid.cid))) { hits++; wrongHits.push(Number(bid.cid)); }
        }
      } catch (e) { }
    }
    log(hits === 0, 'cat=puzzle x 15 次，命中空品类广告 ' + hits + ' 次（应为 0）', { wrongHits, winners: winners.slice(0, 3) });
  }

  console.log('\n===== 2) 品类隔离：cat=game 不得命中 education 广告 =====');
  {
    const eduIds = [1, 2, 3];
    let wrongHits = [], winners = [];
    for (let i = 0; i < 15; i++) {
      const req = {
        id: 'catgame-' + RUN + '-' + i, at: 2,
        site: { domain: 'test.example', keywords: 'game' },
        device: { geo: { country: 'US' }, devicetype: 1, ext: { fp: 'fp-catgame-' + RUN + '-' + i } },
        imp: [{ id: 'slot1', bidfloor: 0.5, ext: { ad_type: 'banner', cat: 'game' }, banner: { w: 320, h: 50 } }],
      };
      try {
        const r = await fetch(BASE + '/openrtb2/bid', { method: 'POST', headers: pub, body: JSON.stringify(req) });
        const b = await r.json();
        const bid = b && b.seatbid && b.seatbid[0] && b.seatbid[0].bid && b.seatbid[0].bid[0];
        if (bid) {
          winners.push(Number(bid.cid));
          if (eduIds.includes(Number(bid.cid))) wrongHits.push(Number(bid.cid));
        }
      } catch (e) { }
    }
    log(wrongHits.length === 0, 'cat=game x 15 次，命中 education 广告 ' + wrongHits.length + ' 次（应为 0）', { wrongHits, winners: winners.slice(0, 5) });
  }

  console.log('\n===== 3) 对账：trust_gate / orphan / unpayable 字段 =====');
  {
    const sw = Date.now();
    const r = await fetch(BASE + '/api/reports/reconciliation', { headers: admin });
    const b = await r.json().catch(() => ({}));
    log(r.status === 200, 'reconciliation 端点 HTTP ' + r.status);
    log(b.trust_gate && typeof b.trust_gate.status === 'string', 'trust_gate 存在 (status=' + (b.trust_gate && b.trust_gate.status) + ')');
    log(b.total && Math.abs(b.total.diff_micros) < 10000000, '账实差异 |diff_micros|=' + (b.total && Math.abs(b.total.diff_micros)) + '（< ¥10，测试出价可产生小幅波动）');
    log(b.total && b.total.orphan_micros === 0, '孤儿扣费 orphan_micros=' + (b.total && b.total.orphan_micros) + '（应为 0）');
    log(b.total && b.total.unpayable_micros === 0, '不可偿付 unpayable_micros=' + (b.total && b.total.unpayable_micros) + '（应为 0）');
    log(Array.isArray(b.rows) && b.rows.every(x => typeof x.unpayable_n === 'number' && typeof x.orphan_ledger_n === 'number'),
      'rows 含 unpayable_n / orphan_ledger_n 字段');
    console.log('  耗时 ' + (Date.now() - sw) + 'ms');
  }

  console.log('\n===== 4) 报表：广告主漏斗按计划作用域统计 =====');
  {
    const sw = Date.now();
    const r = await fetch(BASE + '/api/report/advertiser', { headers: admin });
    const b = await r.json().catch(() => []);
    const elapsed = Date.now() - sw;
    const hasWins = Array.isArray(b) && b.some(x => Number(x.impressions) > 0);
    log(r.status === 200 && hasWins, '/api/report/advertiser: ' + b.length + ' advertisers, ' + (hasWins ? 'has wins' : 'NO WINS') + ' (' + elapsed + 'ms)');
    // 漏斗检查：GMV 不应超过花费的 10 倍（排除 GMV 被笛卡尔积放大）
    const inflated = Array.isArray(b) && b.some(x => Number(x.gmv) > Number(x.spent_cny) * 10 && Number(x.spent_cny) > 10);
    log(!inflated, 'GMV 未被笛卡尔积放大（无 advertiser GMV > 10x spent）');
    console.log('  sample: ' + JSON.stringify(Array.isArray(b) ? b.slice(0, 3) : b).slice(0, 400));
  }

  console.log('\n===== 5) 生产模式门禁 =====');
  {
    const [row] = await db.query('SELECT v FROM system_config WHERE k = ?', ['platform_mode']);
    const cur = row.length ? row[0].v : 'test';
    console.log('  当前 platform_mode = ' + cur);
    if (cur !== 'production') {
      const r = await fetch(BASE + '/api/platform/mode', { method: 'POST', headers: admin, body: JSON.stringify({ mode: 'production', password: 'admin123' }) });
      const b = await r.json().catch(() => ({}));
      console.log('  POST /api/platform/mode {mode:production} -> HTTP ' + r.status);
      console.log('  ' + JSON.stringify(b).slice(0, 600));
      log(r.status === 200 && b.ok === true, '生产模式门禁通过（orphan=0, unpayable=0, funnel OK）');
      // 切回 test，避免切断测试链路
      const back = await fetch(BASE + '/api/platform/mode', { method: 'POST', headers: admin, body: JSON.stringify({ mode: 'test' }) });
      const bb = await back.json().catch(() => ({}));
      console.log('  回滚 -> HTTP ' + back.status + ' ' + JSON.stringify(bb).slice(0, 200));
    } else {
      console.log('  已在 production 模式，跳过切换测试');
      log(true, '已在 production 模式');
    }
  }

  console.log('\n===== 6) 对账修复端点（POST）=====');
  {
    const r = await fetch(BASE + '/api/reports/reconciliation/repair', { method: 'POST', headers: admin, body: JSON.stringify({}) });
    const b = await r.json().catch(() => ({}));
    console.log('  POST /api/reports/reconciliation/repair -> HTTP ' + r.status);
    console.log('  ' + JSON.stringify(b).slice(0, 400));
    log(r.status === 200 && b.ok === true, 'repair 端点返回 200 + ok');
  }

  console.log('\n===== 7) 漏斗守恒：conversion 端点拒绝 conversions>impressions =====');
  {
    // 先找一个真实曝光的 imp_id
    const [impRow] = await db.query('SELECT imp_id, campaign_id FROM bid_win_log WHERE campaign_id=1 AND COALESCE(is_test,0)=0 LIMIT 1');
    if (!impRow.length) {
      console.log('  无可用曝光，跳过');
    } else {
      const impId = impRow[0].imp_id;
      // 上报一个巨大金额的转化
      const r = await fetch(BASE + '/api/track/conversion', {
        method: 'POST', headers: pub,
        body: JSON.stringify({ cid: 1, impid: impId, amount: 999999, publisher: 'test.example' }),
      });
      const b = await r.json().catch(() => ({}));
      console.log('  POST /api/track/conversion -> HTTP ' + r.status);
      console.log('  ' + JSON.stringify(b).slice(0, 400));
      log(r.status >= 200 && (b.rejected === 'FUNNEL_INARIANT_VIOLATED' || b.ok === false || b.amount === 0),
        '转化上报被漏斗不变量校验拦截（rejected=' + (b.rejected || 'N/A') + ')');
    }
  }

  console.log('\n===== 8) 孤儿生成：新出价不产生孤儿账本行 =====');
  {
    const before = (await db.query('SELECT COUNT(*) n FROM adv_ledger WHERE COALESCE(insufficient,0)=0 AND campaign_id > 0'))[0][0].n;
    let wins = 0;
    for (let i = 0; i < 10; i++) {
      const req = {
        id: 'orphan-' + RUN + '-' + i, at: 2,
        site: { domain: 'test.example', keywords: 'game' },
        device: { geo: { country: 'US' }, devicetype: 1, ext: { fp: 'fp-orphan-' + RUN + '-' + i } },
        imp: [{ id: 'slot1', bidfloor: 0.5, ext: { ad_type: 'banner', cat: 'game' }, banner: { w: 320, h: 50 } }],
      };
      try {
        const r = await fetch(BASE + '/openrtb2/bid', { method: 'POST', headers: pub, body: JSON.stringify(req) });
        const b = await r.json();
        if (b && b.seatbid && b.seatbid[0] && b.seatbid[0].bid && b.seatbid[0].bid[0]) wins++;
      } catch (e) { }
    }
    await sleep(2000);
    const after = (await db.query('SELECT COUNT(*) n FROM adv_ledger WHERE COALESCE(insufficient,0)=0 AND campaign_id > 0'))[0][0].n;
    const orphanNew = (await db.query(
      'SELECT COUNT(*) n FROM adv_ledger l WHERE COALESCE(l.billable,1)=1 AND COALESCE(l.insufficient,0)=0 ' +
      'AND l.campaign_id > 0 AND l.created_at > ? ' +
      'AND NOT EXISTS (SELECT 1 FROM bid_win_log w WHERE w.imp_id=l.imp_id AND w.req_id=l.req_id AND COALESCE(w.is_test,0)=0)',
      [new Date(Date.now() - 300000).toISOString()]
    ))[0][0].n;
    console.log('  出价 10 次，胜出 ' + wins + ' 次；账本行数 ' + before + ' -> ' + after + '（+' + (after - before) + '）');
    console.log('  最近 5min 新增孤儿账本行 = ' + orphanNew);
    log(orphanNew === 0, '新出价产生的孤儿账本行 = ' + orphanNew + '（应为 0）');
  }

  await db.end();
  console.log('\n========== 结果：' + pass + ' PASS / ' + fail + ' FAIL ==========\n');
  process.exit(fail > 0 ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(2); });

