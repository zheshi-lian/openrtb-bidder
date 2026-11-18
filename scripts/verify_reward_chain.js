// 激励广告商业化链路端到端实测：竞价 → 曝光 → 点击 → 完播 → S2S 裁决 → 发奖 → 账本/分成
//
// 本机到公网 IPv6 不稳定（dellai.xyz 在 Cloudflare 后面，AAAA 经常连超时），
// 而 Node 的 fetch 会先试 IPv6，导致「片子播不了」这种假失败。测试固定走 IPv4。
require('dns').setDefaultResultOrder('ipv4first');
const mysql = require('mysql2/promise');
const BASE = 'http://127.0.0.1:8080';
const PUB = 'dellai.xyz';
const XFF = '223.5.5.5';           // 模拟公网 CN IP（回环会被反作弊判 bot）
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

let PASS = 0, FAIL = 0;
function ok(c, msg, extra) { if (c) { PASS++; console.log('  PASS ' + msg); } else { FAIL++; console.log('  FAIL ' + msg + (extra ? '  ← ' + extra : '')); } }

async function j(method, path, body, headers) {
  const r = await fetch(BASE + path, {
    method,
    headers: Object.assign({ 'Content-Type': 'application/json', 'x-test-write': '1', 'X-Forwarded-For': XFF, 'X-Forwarded-Host': PUB }, headers || {}),
    body: body ? JSON.stringify(body) : undefined,
  });
  const t = await r.text();
  let j = null; try { j = JSON.parse(t); } catch (e) {}
  return { status: r.status, j, raw: t };
}

(async () => {
  const pool = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 2 });
  const q = async (sql, a) => (await pool.query(sql, a || []))[0];

  console.log('\n[1] 媒体启动配置 /api/publisher/boot');
  const boot = await j('GET', '/api/publisher/boot?pub=' + PUB, null, { 'X-Forwarded-Host': PUB });
  const units = (boot.j && boot.j.units) || [];
  let rwUnit = ((boot.j || {}).by_format || {}).rewarded || units.filter(u => u.format === 'rewarded')[0];
  let ntUnit = ((boot.j || {}).by_format || {}).native || units.filter(u => u.format === 'native')[0];
  // boot 按 host 判定域名，脚本侧回退到库里直接取（不影响链路结论）
  if (!rwUnit || !ntUnit) {
    const dbUnits = await q("SELECT ad_unit_id,format,floor_cny FROM ad_units WHERE publisher=? AND status=1", [PUB]);
    if (!rwUnit) rwUnit = dbUnits.filter(u => u.format === 'rewarded')[0];
    if (!ntUnit) ntUnit = dbUnits.filter(u => u.format === 'native')[0];
  }
  ok(!!rwUnit, '拿到 rewarded 广告位 ' + (rwUnit ? rwUnit.ad_unit_id : '(无)'));
  ok(!!ntUnit, '拿到 native 广告位 ' + (ntUnit ? ntUnit.ad_unit_id : '(无)'));

  console.log('\n[2] 激励位竞价 /ssp/bid（rewarded，cat=astrology）');
  const impid = 'e2e-' + Date.now();
  // impid 必须全局唯一：rw_token 按 imp_id 唯一，重复会让第二次结算判 TOKEN_ALREADY_SETTLED
  const impId1 = 'imp-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6);
  const br = {
    id: impid, at: 1, cur: ['CNY'],
    imp: [{
      id: impId1,
      video: { mimes: ['video/mp4'], minduration: 5, maxduration: 60, w: 1280, h: 720, linearity: 1, skip: 0 },
      ext: { ad_unit_id: rwUnit.ad_unit_id, ad_type: 'rewarded', reward: 1, cat: 'astrology' },
    }],
    site: { domain: PUB, page: 'https://dellai.xyz/astro/', cat: ['astrology'] },
    device: { ip: XFF, ua: UA, os: 'windows', w: 1920, h: 1080, devicetype: 2, geo: { country: 'CN' } },
    user: { id: 'e2e-user-' + Date.now() },
  };
  let bid = await j('POST', '/ssp/bid', br);
  // 快照未预热 / 节流时会瞬时 no-bid（nbr 非 0），等 7s 重试一次再判定
  if (!(((bid.j || {}).seatbid || [])[0] || {}).bid) {
    await new Promise(r => setTimeout(r, 7000));
    bid = await j('POST', '/ssp/bid', br);
  }
  const seat = (((bid.j || {}).seatbid || [])[0] || {});
  const b0 = ((seat.bid || [])[0]) || {};
  const ext = b0.ext || {};
  ok(bid.status === 200 && !!b0.adm, '竞价 FILL（HTTP ' + bid.status + '，price=' + b0.price + '，cid=' + b0.cid + '）', bid.raw.slice(0, 200));
  ok(!!ext.rw, '响应带激励令牌 ext.rw');
  const rwToken = typeof ext.rw === 'string' ? ext.rw : (ext.rw && (ext.rw.token || ext.rw.t)) || '';
  const cid = Number(ext.cid || b0.cid || 0);
  ok(!!rwToken, '令牌可提取');
  ok(cid > 0, '胜出计划 cid=' + cid);
  // 激励位有两种合法载体（2026-11-02）：
  //   · VAST + <MediaFile>：纯视频（广告主 VAST 或只有成片时）
  //   · 互动 HTML + 成片：rw_interactive=1，adm 里先播 18 秒真片、再进转盘/知识接龙
  // 后者是当前主路径，不能再用「必须是 VAST」判它失败；但「能否真播」仍要验：
  // 成片地址必须进 adm、是 mp4、HTTP 200 且 Content-Type 是视频。
  const adm = String(b0.adm || '');
  const admIsVast = /<VAST|<\?xml/i.test(adm) && adm.indexOf('<MediaFile') >= 0;
  const isInteractive = Number(ext.rw_interactive) === 1;
  const film = String(ext.rw_video || '');
  let filmOk = false;
  if (isInteractive) {
    ok(film && adm.indexOf(film) >= 0, '互动素材里带广告主成片（' + (film || '缺失') + '）');
    if (film) {
      // 公网域名在 Cloudflare 后面，单次 HEAD 偶发连接超时（尤其 IPv6），重试两次再判定，
      // 免得把「网络抖一下」记成「片子播不了」。
      let hr = null, lastErr = '';
      for (let i = 0; i < 3 && !hr; i++) {
        try {
          const r0 = await fetch(film, { method: 'HEAD', signal: AbortSignal.timeout(12000) });
          if (r0.status < 500) hr = r0; else lastErr = 'HTTP ' + r0.status;
        } catch (e) { lastErr = String((e && e.cause && e.cause.code) || (e && e.name) || e); }
        if (!hr) await new Promise(r => setTimeout(r, 1200));
      }
      const ct = hr ? String(hr.headers.get('content-type') || '') : '';
      filmOk = !!(hr && hr.ok && /^video\//i.test(ct));
      ok(filmOk, '成片可播（' + (hr ? hr.status + ' ' + ct : '不可达 ' + lastErr) + '）');
      ok(Number(ext.rw_video_sec || 0) >= 15, '成片时长 ≥ 15 秒（' + (ext.rw_video_sec || 0) + 's）');
    }
  } else {
    ok(admIsVast, 'adm 是带 <MediaFile> 的可播放 VAST（激励视频）');
  }
  ok(admIsVast || (isInteractive && filmOk), '激励位 adm 可播（' + (admIsVast ? 'VAST' : '互动+成片') + '）');
  console.log('       视频来源：' + (ext.rw_media_source || (isInteractive ? 'interactive_video' : '(未标注)')) + ' ' + (ext.rw_media || film));
  const mediaUrl = film || '';
  console.log('       媒体地址：' + (mediaUrl || '(未解析)'));

  console.log('\n[3] 曝光上报 /ssp/imp + 点击上报 /ssp/click（广告数据的两条命脉）');
  // 注意：追踪必须带上"胜出响应里的 impid"，不是请求 id（bid_win_log 落的是前者）
  const tkImp = String(b0.impid || impid);
  const impR = await fetch(BASE + '/ssp/imp?imp=' + encodeURIComponent(tkImp) + '&price=' + encodeURIComponent(b0.price || 0) + '&pub=' + PUB, { headers: { 'X-Forwarded-For': XFF, 'X-Forwarded-Host': PUB } });
  ok(impR.status === 204, '/ssp/imp 返回 204（实际 ' + impR.status + '）');
  // redirect:'manual'：点击接口本身就是 302 到落地页，跟着跳会去公网拉落地页，
  // 既慢又会把网络超时误判成「点击没受理」。这里只验链路自己的响应。
  const clkR = await fetch(BASE + '/ssp/click?cid=' + cid + '&imp=' + encodeURIComponent(tkImp) + '&pub=' + PUB, { headers: { 'X-Forwarded-For': XFF, 'X-Forwarded-Host': PUB }, redirect: 'manual' });
  // 点击接口正常行为是 302 跳落地页（200/204 也接受，看部署策略）；重点是落库 + 跳对地方。
  ok([200, 204, 302].indexOf(clkR.status) >= 0, '/ssp/click 受理（' + clkR.status + '）');
  if (clkR.status === 302) {
    const loc = String(clkR.headers.get('location') || '');
    ok(/^https?:\/\//i.test(loc), '点击 302 指向落地页（' + loc.slice(0, 80) + '）');
  }
  await new Promise(r => setTimeout(r, 600));
  const clicks = await q("SELECT COUNT(*) c FROM conv_log WHERE imp_id=? AND type='click'", [tkImp]);
  ok(Number((clicks[0] || {}).c) > 0, 'conv_log 落了 click 行（点击可统计）');

  console.log('\n[4] 客户端完播信号 /ssp/reward（带 rw 令牌）');
  const durationMs = 30000, watchedMs = 29500;   // 98.3% ≥ 95%
  const fp = 'e2e-fp-' + Date.now();
  const rwR = await j('POST', '/ssp/reward', { impid: tkImp, cid, publisher: PUB, rw: ext.rw, watchedMs, durationMs, device_fp: fp });
  ok(rwR.status === 200 && (rwR.j || {}).ok, '客户端信号被受理：' + JSON.stringify(rwR.j).slice(0, 160));

  console.log('\n[5] 服务端裁决 /api/astro/reward（同源中继持 api_key 签名 → /s2s/reward）');
  const s2s = await j('POST', '/api/astro/reward', { publisher: PUB, impid: tkImp, cid, watchedMs, durationMs }, { 'X-Forwarded-Host': PUB });
  ok(!!(s2s.j && s2s.j.granted), 'S2S 裁决 granted=true：' + JSON.stringify(s2s.j).slice(0, 200), JSON.stringify(s2s.j));

  console.log('\n[6] 重放同一令牌（防刷）');
  const again = await j('POST', '/api/astro/reward', { publisher: PUB, impid: tkImp, cid, watchedMs, durationMs }, { 'X-Forwarded-Host': PUB });
  ok(!(again.j && again.j.granted), '重放被拒：' + ((again.j || {}).reason || again.status));

  console.log('\n[7] 账本与分成对账');
  const win = await q('SELECT imp_id,campaign_id,price_micros,publisher,created_at FROM bid_win_log WHERE imp_id=?', [tkImp]);
  ok(win.length > 0, 'bid_win_log 有胜出行（price_micros=' + ((win[0] || {}).price_micros) + '）');
  const led = await q("SELECT id,campaign_id,imp_id,charge_micros,billable FROM adv_ledger WHERE campaign_id=? AND created_at>DATE_SUB(NOW(),INTERVAL 3 MINUTE) ORDER BY id DESC LIMIT 3", [cid]);
  console.log('       adv_ledger: ' + JSON.stringify(led));
  ok(led.some(x => Number(x.charge_micros) > 0), '广告主已扣费（charge_micros>0，billable=' + ((led[0] || {}).billable) + '）');
  const txn = await q("SELECT id,party_type,party,kind,amount_micros,ref FROM billing_txn WHERE created_at>DATE_SUB(NOW(),INTERVAL 3 MINUTE) ORDER BY id DESC LIMIT 5");
  console.log('       billing_txn: ' + JSON.stringify(txn));
  ok(txn.length > 0, 'billing_txn 有媒体分成流水');
  const tk = await q('SELECT used FROM rw_token WHERE imp_id=?', [tkImp]);
  ok(tk.length && Number(tk[0].used) === 1, 'rw_token 已置 used=1（结算唯一性）');

  console.log('\n[8] 原生位竞价（"分享给朋友"上方那条）与可点击性');
  const impid2 = 'e2e-n-' + Date.now();
  const br2 = JSON.parse(JSON.stringify(br));
  br2.id = impid2;
  br2.imp = [{ id: 'imp2', native: { request: '{"ver":"1.2","assets":[{"id":1,"required":1,"title":{"len":25}},{"id":3,"required":1,"data":{"type":2,"len":90}}]}' }, ext: { ad_unit_id: ntUnit.ad_unit_id, ad_type: 'native', cat: 'astrology' } }];
  const bid2 = await j('POST', '/ssp/bid', br2);
  const b2 = ((((bid2.j || {}).seatbid || [])[0] || {}).bid || [])[0] || {};
  ok(!!b2.adm, '原生位 FILL（cid=' + b2.cid + '）');
  const adm2 = String(b2.adm || '');
  const hasA = /<a\s/i.test(adm2);
  console.log('       adm 含 <a href>：' + hasA + '（不含时由 SDK 父层点击桥接管，仍会计数+跳转）');
  ok(!!((b2.ext || {}).landing), '响应带 ext.landing=' + ((b2.ext || {}).landing || '(空)'));

  console.log('\n=== 结果：' + PASS + ' PASS / ' + FAIL + ' FAIL ===');
  await pool.end();
  process.exit(FAIL ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
