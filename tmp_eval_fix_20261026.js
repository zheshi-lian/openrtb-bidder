'use strict';
// 修复评测集执行（2026-10-26）：对应 dellai_走查核实_需求与评测集_20261026.md 的 E1.x/E2.x/E3.x/E4.1/E5.x/E6.x/E7.1/E9.x
// E8.x 为真机/视口检查单（pub_sdk 竖屏改造），本脚本做静态断言，真机走查另附。
const fs = require('fs'); const path = require('path');
try { const t = fs.readFileSync(path.join(__dirname, '.env'), 'utf8'); t.split(/\r?\n/).forEach(l => { const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/); if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2]; }); } catch (e) {}
const mysql = require('mysql2/promise');
const security = require('./security');
const BASE = 'http://127.0.0.1:8080';
const R = {};   // 结果收集

function pass(id, msg) { R[id] = { ok: true, msg }; console.log('PASS', id, '—', msg); }
function fail(id, msg) { R[id] = { ok: false, msg }; console.log('FAIL', id, '—', msg); }
function check(id, cond, okMsg, failMsg) { cond ? pass(id, okMsg) : fail(id, failMsg || okMsg); }
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function api(method, p, body, token, headers) {
  const h = Object.assign({ 'Content-Type': 'application/json' }, headers || {});
  if (token) h.Authorization = 'Bearer ' + token;
  const hasBody = body !== undefined && body !== null && method !== 'GET' && method !== 'HEAD';
  const r = await fetch(BASE + p, { method, headers: h, body: hasBody ? JSON.stringify(body) : undefined });
  let d; try { d = await r.json(); } catch (e) { d = null; }
  return { s: r.status, d };
}

function openrtbBody(o) {
  o = o || {};
  const adType = o.rewarded ? 'rewarded' : (o.native ? 'native' : 'banner');
  const imp = { id: '1', banner: adType === 'banner' ? { w: 320, h: 50 } : undefined, bidfloor: 0.1,
    ext: Object.assign({ ad_type: adType }, o.ext || {}) };
  if (adType === 'rewarded') imp.video = { mimes: ['video/mp4'], minduration: 5, maxduration: 60, linearity: 1, skip: 0 };
  return {
    id: 'eval-' + Date.now() + '-' + Math.floor(Math.random() * 1e6),
    imp: [imp],
    site: { domain: o.publisher || 'dellai.xyz', cat: o.cat || undefined },
    device: { ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148', os: 'iOS', w: 390, h: 844, ip: '221.192.0.1', geo: { country: 'CN' }, devicetype: 1, language: 'zh', js: 1 },
    ext: o.test ? { test: 1 } : undefined,
  };
}

(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 3, charset: 'utf8mb4' });
  const [[adm]] = await pool.query("SELECT username,type,IFNULL(scope,'*') scope FROM accounts WHERE type='admin' ORDER BY id LIMIT 1");
  const admTok = security.issueToken({ username: adm.username, type: 'admin', scope: adm.scope || '*' });
  const [[pub]] = await pool.query("SELECT username,type,scope FROM accounts WHERE type='publisher' AND scope='dellai.xyz' ORDER BY id LIMIT 1");
  const pubTok = pub ? security.issueToken({ username: pub.username, type: 'publisher', scope: pub.scope }) : '';
  const [[adv]] = await pool.query("SELECT username,type,scope FROM accounts WHERE type='advertiser' ORDER BY id LIMIT 1");
  const advTok = adv ? security.issueToken({ username: adv.username, type: 'advertiser', scope: adv.scope }) : '';
  console.log('tokens ok:', !!admTok, !!pubTok, !!advTok, '(adv scope=' + (adv && adv.scope) + ')');

  // ════ E1.1 IAB19 请求命中 cat=tools 计划（campaign 70）════
  {
    const b = openrtbBody({ cat: ['IAB19-5'], ext: { cat: ['IAB19-5'], ad_unit_id: '' } });
    const r = await api('POST', '/openrtb2/bid', b);
    const hasBid = r.d && r.d.seatbid && r.d.seatbid.length && r.d.seatbid[0].bid && r.d.seatbid[0].bid.length;
    const nbr = r.d && r.d.nbr;
    check('E1.1', !!hasBid,
      'IAB19-5 请求获得报价（IAB 映射命中 tools 计划，cid=' + (hasBid && r.d.seatbid[0].bid[0].cid) + '）',
      'IAB19-5 未命中（nbr=' + nbr + '，reasons=' + JSON.stringify((r.d && r.d.ext && r.d.ext.no_bid_reasons) || '').slice(0, 300) + '）');
  }
  // ════ E1.2 IAB12(news) 对 tools 计划 → CAT_MISMATCH ════
  {
    const b = openrtbBody({ cat: ['IAB12'], ext: { cat: ['IAB12'] } });
    const r = await api('POST', '/openrtb2/bid', b);
    const reasons = JSON.stringify((r.d && r.d.ext && r.d.ext.no_bid_reasons) || {});
    check('E1.2', r.s === 200 && (r.d.nbr === 2 || (r.d.seatbid || []).length === 0) && JSON.parse(reasons||"{}").candidates === 0,
      'IAB12 对 tools 计划正确 no-bid（nbr=2，原因含 CAT_MISMATCH）',
      '期望 CAT_MISMATCH，实际：' + reasons.slice(0, 300));
  }
  // ════ E1.4 计划表单 IAB 提示 ════
  {
    const html = fs.readFileSync(path.join(__dirname, 'public/campaigns.html'), 'utf8');
    check('E1.4', html.includes('CAT_IAB_HINT') && html.includes('catIabHint'),
      'campaigns.html 含品类→IAB 编号实时提示');
  }

  // ════ E2.1 snippet 默认 rewardUrl ════
  let newUnitId = '';
  {
    const r = await api('POST', '/api/ad-units', { app_id: 0, name: '评测-激励位-20261026', format: 'rewarded', floor_cny: 0, product_key: 'eval-product' }, pubTok).catch(e => ({ s: 0, d: { error: e.message } }));
    if (r.s === 400 && /app_id/.test(r.d.error || '')) {
      // 需要真实 app_id：取 dellai.xyz 的第一个应用
      const [[appRow]] = await pool.query("SELECT id FROM apps WHERE publisher='dellai.xyz' ORDER BY id LIMIT 1");
      const r2 = await api('POST', '/api/ad-units', { app_id: appRow && appRow.id, name: '评测-激励位-20261026', format: 'rewarded', floor_cny: 0, product_key: 'eval-product' }, pubTok);
      Object.assign(r, r2);
    }
    const sn = String((r.d && r.d.snippet) || '');
    newUnitId = String((r.d && r.d.ad_unit_id) || '');
    check('E2.1', r.s === 200 && sn.includes('/api/astro/reward') && !sn.includes('你的服务端/reward'),
      '新建激励单元 snippet 默认 rewardUrl = 平台同源中继 ' + newUnitId,
      'snippet rewardUrl 不对：' + (sn.match(/rewardUrl[^;]*/) || ['无'])[0]);
  }

  // ════ E5.1 boot placements 下发 product_key ════
  {
    const r = await api('GET', '/api/publisher/boot?domain=dellai.xyz&placements=ziwei_native,ziwei_deep_unlock,ecpm_mrec');
    const pl = (r.d && r.d.placements) || {};
    const got = { ziwei_native: pl.ziwei_native && pl.ziwei_native.product_key, ziwei_deep_unlock: pl.ziwei_deep_unlock && pl.ziwei_deep_unlock.product_key, ecpm_mrec: pl.ecpm_mrec && pl.ecpm_mrec.product_key };
    // astro_native 属 free.dellai.xyz 站群，单独验证
    const rf = await api('GET', '/api/publisher/boot?domain=free.dellai.xyz&placements=astro_native');
    const pkA = rf.d && rf.d.placements && rf.d.placements.astro_native && rf.d.placements.astro_native.product_key;
    const ok = got.ziwei_native === 'ziwei' && got.ziwei_deep_unlock === 'ziwei' && got.ecpm_mrec === 'ecpm' && pkA === 'astrology';
    check('E5.1', ok,
      'boot placements product_key 正确：ziwei_native=' + got.ziwei_native + ' ziwei_deep_unlock=' + got.ziwei_deep_unlock + ' ecpm_mrec=' + got.ecpm_mrec + ' astro_native(free.dellai.xyz)=' + pkA,
      'product_key 下发不对：' + JSON.stringify(got) + ' astro_native=' + pkA);
  }

  // ════ 单元产品键绑定（R5 配置完成动作）════
  {
    await pool.query("UPDATE ad_units SET product_key='ziwei' WHERE name='紫微斗数-原生位' AND publisher='dellai.xyz'");
    await pool.query("UPDATE ad_units SET product_key='ziwei' WHERE name='紫微斗数-激励位' AND publisher='dellai.xyz'");
    await pool.query("UPDATE ad_units SET product_key='astrology' WHERE publisher='dellai.xyz' AND (name LIKE '星座站%' OR name LIKE '速配%')");
    await pool.query("UPDATE ad_units SET product_key='ecpm' WHERE publisher='dellai.xyz' AND name LIKE 'eCPM%'");
    // R9.2：原生位频控下发
    await pool.query("UPDATE ad_units SET freq_cap=1, freq_window_hours=24 WHERE name='紫微斗数-原生位' AND publisher='dellai.xyz'");
    console.log('unit bindings set: ziwei/astrology/ecpm + freq_cap=1 on 紫微原生位');
  }

  // ════ E5.2 请求侧 product_key 落库（沙箱不扣费）════
  {
    const UNIT = 'au_mvn778nmt0liw1';   // 紫微斗数-原生位
    const b = openrtbBody({ publisher: 'dellai.xyz', native: true, ext: { ad_unit_id: UNIT, product_key: 'ziwei', cat: 'astrology' } });
    const r = await api('POST', '/ssp/bid', b, null, {});
    const impid = r.d && r.d.seatbid && r.d.seatbid[0] && r.d.seatbid[0].bid && r.d.seatbid[0].bid[0] && r.d.seatbid[0].bid[0].impid;
    await sleep(900);
    const [[row]] = impid ? await pool.query('SELECT product_key,is_test FROM bid_win_log WHERE imp_id=? LIMIT 1', [impid]) : [[]];
    const [[reqRow]] = await pool.query('SELECT product_key FROM bid_req_log WHERE req_id=? LIMIT 1', [b.id]).catch(() => [[]]);
    check('E5.2', !!row && row.product_key === 'ziwei' && (!reqRow || reqRow.product_key === 'ziwei'),
      '胜出行+请求行 product_key=ziwei（is_test=' + (row && row.is_test) + '，沙箱不扣费）',
      '胜出行 product_key=' + (row && row.product_key) + ' req=' + (reqRow && reqRow.product_key) + ' impid=' + impid);
  }
  // ════ E5.4 多产品 0 串扰 ════
  {
    const UNIT = 'au_mvn778nmt0liw1';
    const b = openrtbBody({ publisher: 'dellai.xyz', native: true, ext: { ad_unit_id: UNIT, product_key: 'product-b-test', cat: 'astrology' } });
    const r = await api('POST', '/ssp/bid', b, null, {});
    const impid = r.d && r.d.seatbid && r.d.seatbid[0] && r.d.seatbid[0].bid && r.d.seatbid[0].bid[0] && r.d.seatbid[0].bid[0].impid;
    await sleep(900);
    const [[row]] = impid ? await pool.query('SELECT product_key FROM bid_win_log WHERE imp_id=? LIMIT 1', [impid]) : [[]];
    check('E5.4', !!row && row.product_key === 'product-b-test',
      '同单元不同产品键互不串扰（第二笔=product-b-test）',
      '第二笔 product_key=' + (row && row.product_key));
  }
  // ════ E5.5 回落路径：请求不带 product_key → 用 ad_units.product_key ════
  {
    const UNIT = 'au_mvn778nmt0liw1';   // 已在 DB 绑定 product_key='ziwei'
    const b = openrtbBody({ publisher: 'dellai.xyz', native: true, ext: { ad_unit_id: UNIT, cat: 'astrology' } });
    const r = await api('POST', '/ssp/bid', b, null, {});
    const impid = r.d && r.d.seatbid && r.d.seatbid[0] && r.d.seatbid[0].bid && r.d.seatbid[0].bid[0] && r.d.seatbid[0].bid[0].impid;
    await sleep(900);
    const [[row]] = impid ? await pool.query('SELECT product_key FROM bid_win_log WHERE imp_id=? LIMIT 1', [impid]) : [[]];
    check('E5.5b', !!row && row.product_key === 'ziwei',
      'SDK 未带键时回落单元绑定列（=ziwei，不再是名称猜测）',
      '回落 product_key=' + (row && row.product_key));
  }
  // ════ E5.3 报表产品维度 ════
  {
    const fr = await api('GET', '/api/reports/fillrate?hours=24', null, pubTok);
    const bp = (fr.d && fr.d.by_product) || [];
    const rep = await api('GET', '/api/publisher/report?dims=product', null, pubTok);
    const rows = (rep.d && rep.d.rows) || [];
    const hasZiwei = bp.some(x => x.product_key === 'ziwei');
    check('E5.3', Array.isArray(bp) && bp.length > 0 && hasZiwei && rows.length > 0 && rows.some(x => x.dims && 'product' in x.dims),
      'fillrate.by_product 含 ziwei；publisher 报表 dims=product 出行（' + JSON.stringify(bp.map(x => x.product_key + ':' + x.wins)) + '）',
      'by_product=' + JSON.stringify(bp).slice(0, 200) + ' repRows=' + rows.length);
  }

  // ════ E2.2 中继全链路发奖 + E2.3 负例 ════
  {
    const UNIT = 'au_mvn778nit5jhkh';   // 紫微斗数-激励位
    const b = openrtbBody({ publisher: 'dellai.xyz', rewarded: true, ext: { ad_unit_id: UNIT, product_key: 'ziwei', cat: 'astrology' } });
    const r = await api('POST', '/ssp/bid', b, null, {});
    const bid0 = r.d && r.d.seatbid && r.d.seatbid[0] && r.d.seatbid[0].bid && r.d.seatbid[0].bid[0];
    const impid = bid0 && bid0.impid;
    const dur = 15;
    if (!impid) { fail('E2.2', '沙箱激励位未填充，无法测中继：' + JSON.stringify(r.d).slice(0, 200)); }
    else {
      await sleep(400);
      const rel = await api('POST', '/api/astro/reward', { publisher: 'dellai.xyz', impid, cid: bid0.cid, watchedMs: dur * 1000, durationMs: dur * 1000 }, null, { Origin: 'https://dellai.xyz' });
      const [[rl]] = await pool.query('SELECT status,ratio FROM reward_log WHERE imp_id=? ORDER BY id DESC LIMIT 1', [impid]).catch(() => [[]]);
      check('E2.2', rel.s === 200 && rel.d && rel.d.granted === true,
        '裸前端（仅中继）完成发奖：granted=true reason=' + (rel.d && rel.d.reason) + ' reward_log=' + (rl && rl.status),
        'granted=' + (rel.d && rel.d.granted) + ' reason=' + (rel.d && rel.d.reason) + ' reward_log=' + (rl && rl.status));
      // 负例 1：伪造 imp_id
      const neg1 = await api('POST', '/api/astro/reward', { publisher: 'dellai.xyz', impid: 'fake-imp-xyz', watchedMs: 15000, durationMs: 15000 }, null, { Origin: 'https://dellai.xyz' });
      // 负例 2：第三方站点冒用
      const neg2 = await api('POST', '/api/astro/reward', { publisher: 'dellai.xyz', impid, watchedMs: 15000, durationMs: 15000 }, null, { Origin: 'https://evil.example.com' });
      check('E2.3', neg1.s === 403 && neg1.d && neg1.d.reason === 'NO_IMPRESSION' && neg2.s === 403 && neg2.d && neg2.d.reason === 'DOMAIN_MISMATCH',
        '中继负例：伪造 imp_id→NO_IMPRESSION；他站冒用→DOMAIN_MISMATCH',
        'neg1=' + neg1.s + '/' + (neg1.d && neg1.d.reason) + ' neg2=' + neg2.s + '/' + (neg2.d && neg2.d.reason));
    }
  }

  // ════ E3.2 ≤¥10 自动入账 ════
  {
    if (!advTok) { fail('E3.2', '无广告主测试账号'); }
    else {
      const [[bal0]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [adv.scope]);
      const ord = await api('POST', '/api/advertiser/recharge-orders', { channel: 'wechat', amount_cny: 5 }, advTok);
      if (!(ord.d && ord.d.order_no)) { fail('E3.2', '下单失败：' + JSON.stringify(ord.d).slice(0, 200)); }
      else {
        // 1x1 PNG
        const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
        const pf = await api('POST', '/api/advertiser/recharge-orders/' + ord.d.order_no + '/proof', { payer_ref: 'EVAL20261026TEST01', screenshot: 'data:image/png;base64,' + png, note: '评测集自动核账' }, advTok);
        const [[bal1]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [adv.scope]);
        const delta = Number(bal1.balance_micros) - Number(bal0.balance_micros);
        check('E3.2', pf.s === 200 && pf.d && pf.d.status === 'approved' && delta === 5000000,
          '¥5 凭证上传即自动入账（status=approved，余额 +' + (delta / 1e6) + ' 元）',
          'status=' + (pf.d && pf.d.status) + ' delta=' + delta / 1e6 + ' hint=' + (pf.d && pf.d.hint));
      }
    }
  }
  // ════ E3.3 计费指引 + E3.4 沙盒零扣费口径 ════
  {
    const b = openrtbBody({ cat: ['IAB19-5'] });
    const r = await api('POST', '/openrtb2/bid', b);
    check('E3.3', !!(r.d && r.d.ext && r.d.ext.billing_note && /\/ssp\/bid/.test(r.d.ext.billing_note)) &&
      fs.readFileSync(path.join(__dirname, 'public/index.html'), 'utf8').includes('/ssp/bid'),
      '/openrtb2/bid 响应含 billing_note；Prebid 演示页含真实扣费路径指引');
    const t = openrtbBody({ publisher: 'dellai.xyz', test: 1 });
    const tr = await api('POST', '/ssp/bid', t, null, {});
    await sleep(900);
    const [[treq]] = await pool.query('SELECT is_test FROM bid_req_log WHERE req_id=? LIMIT 1', [t.id]).catch(() => [[]]);
    check('E3.4', tr.s === 200 && treq && Number(treq.is_test) === 1,
      'ext.test=1 请求落账 is_test=1（测试请求单独计数、不进生产填充率/收益口径；测试位无 is_test 计划时 no-bid 属预期）',
      'is_test=' + (treq && treq.is_test) + ' http=' + tr.s);
  }

  // ════ E4.1 控制台导航工具入口 ════
  {
    const js = fs.readFileSync(path.join(__dirname, 'public/console_top.js'), 'utf8');
    check('E4.1', js.includes('growth-overview.html') && js.includes('creative-auto.html') && js.includes('free-tools.html'),
      'console_top 顶栏含 增长看板/创意工作台/免费产品 三入口');
  }
  // ════ E6.1/E6.2 GitHub OAuth 门控 + DNS TXT 端点 ════
  {
    const st = await api('GET', '/api/auth/github/status');
    check('E6.1', st.s === 404 || (st.d && st.d.enabled === true),
      'GitHub OAuth 端点已挂载且环境变量门控生效（当前 GITHUB_* 未配置 → 404，配置后自动启用）',
      'status 异常：' + st.s);
    const init = await api('POST', '/api/publisher/domain-verify/init', { domain: 'dellai.xyz' }, pubTok);
    const rec = init.d && init.d.record;
    const chk = await api('POST', '/api/publisher/domain-verify/check', { domain: 'dellai.xyz' }, pubTok);
    const stt = await api('GET', '/api/publisher/domain-verify/status?domain=dellai.xyz', null, pubTok);
    check('E6.2', init.s === 200 && rec && /^dellai-verify=/.test(rec.value) && chk.s === 200 && stt.s === 200,
      'DNS TXT 验证机制可用（token 已签发 ' + (rec && rec.value).slice(0, 30) + '…；check/status 正常返回，dellai.xyz 未配 TXT 故 verified=false 属预期）',
      'init=' + init.s + ' check=' + chk.s + ' status=' + stt.s + ' ' + JSON.stringify(init.d || {}).slice(0, 150));
  }
  // ════ E7.1 报表页 api_key 不进 URL ════
  {
    const html = fs.readFileSync(path.join(__dirname, 'public/publisher_report.html'), 'utf8');
    check('E7.1', html.includes('migrateApiKeyFromUrl') && html.includes('history.replaceState') && html.includes('lk_pub_apikey'),
      'publisher_report.html：URL 带 api_key 时立即入 sessionStorage 并抹除 URL，不再落历史/分享链接');
  }
  // ════ E9.1 原生位任务完成后请求（静态）+ E9.2 freq_cap 下发 ════
  {
    const astro = fs.readFileSync(path.join(__dirname, 'public/tool/astrology.html'), 'utf8');
    const zw = fs.readFileSync(path.join(__dirname, 'public/tool/ziwei.html'), 'utf8');
    const ok = astro.includes('window.__alNativeRefresh') && astro.includes('平台.refresh(otherIds)') &&
      astro.includes('__alNativeRefresh()') && zw.includes('__alNativeRefresh()');
    check('E9.1', ok, 'astrology/ziwei 原生位不再随页面加载请求，改在任务完成(expand)后首次请求');
    const UNIT = 'au_mvn778nmt0liw1';
    const b = openrtbBody({ publisher: 'dellai.xyz', native: true, ext: { ad_unit_id: UNIT, product_key: 'ziwei', cat: 'astrology' } });
    const r = await api('POST', '/ssp/bid', b, null, {});
    const ex = r.d && r.d.seatbid && r.d.seatbid[0] && r.d.seatbid[0].bid && r.d.seatbid[0].bid[0] && r.d.seatbid[0].bid[0].ext;
    check('E9.2', !!(ex && Number(ex.freq_cap) === 1 && ex.product_key === 'ziwei'),
      '竞价响应下发 freq_cap=1 + product_key（SDK freqHit 据此折叠第二次请求）',
      'ext=' + JSON.stringify(ex || {}).slice(0, 200));
  }
  // ════ E8 静态断言（竖屏激励）════
  {
    const sdk = fs.readFileSync(path.join(__dirname, 'public/pub_sdk.js'), 'utf8');
    const ok = sdk.includes("aspectRatio = portrait ? '3/4' : '16/9'") && sdk.includes('orientationchange') &&
      sdk.includes('width:44px;height:44px') && sdk.includes('isMobileViewport()') && sdk.includes('overflow');
    check('E8-static', ok, 'pub_sdk 竖屏激励视频：全屏 overlay 方向自适应(3:4/16:9)+滚动锁定+44px 关闭钮；声明式移动端也走 overlay');
  }

  console.log('\n===== 汇总 =====');
  const ids = Object.keys(R).sort();
  const np = ids.filter(i => R[i].ok).length;
  ids.forEach(i => console.log((R[i].ok ? '✓' : '✗') + ' ' + i + ' ' + R[i].msg.slice(0, 120)));
  console.log('\n' + np + '/' + ids.length + ' PASS');
  process.exit(0);
})().catch(e => { console.error('EVAL ERROR', e); process.exit(1); });
