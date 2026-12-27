#!/usr/bin/env node
/* verify_fortune_ads.js —— 每日运势 5 个广告位真实竞价填充自检（只读，不触发扣费）
 *
 * 为什么需要：2026-12-27 实测发现合并页/长尾页虽已接 pub_sdk.js + boot 下发单元，
 * 但 2 个 native 位因在投 astrology 计划缺 native 形态素材而长期 0 填充（no-bid），
 * 「流量来了变不了现」在供给侧并未闭环。给计划 313 补 native 素材后 5/5 全 FILL。
 * 本脚本按 pub_sdk.js 的真实请求格式打 /ssp/bid（不再用错误的 banner 探针），
 * 断言每个 placement 都真实有 bid，配置漂移时立刻报错。
 *
 * 用法：node scripts/verify_fortune_ads.js [base] [--json]
 */
'use strict';
const BASE = process.argv[2] && process.argv[2].startsWith('http') ? process.argv[2].replace(/\/$/, '') : 'http://localhost:8080';
const AS_JSON = process.argv.includes('--json');
const PLACEMENTS = ['astro_native', 'tarot_native', 'astro_deep_unlock', 'tarot_deep_unlock', 'ziwei_deep_unlock'];
const IP = '203.0.113.42';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36';

async function main() {
  let pass = 0, fail = 0;
  const results = [];
  const bootRes = await fetch(BASE + '/api/publisher/boot?domain=dellai.xyz&placements=' + PLACEMENTS.join(','));
  const boot = await bootRes.json();
  if (!boot || !boot.ok || !boot.placements) {
    console.error('FAIL boot: 归因域 dellai.xyz 未下发 placement');
    process.exit(1);
  }
  for (const key of PLACEMENTS) {
    const p = boot.placements[key];
    if (!p || !p.ad_unit_id) { fail++; results.push({ key, ok: false, reason: 'placement_missing' }); continue; }
    const iid = 'vrfy_fd_' + Date.now() + '_' + key;
    const ext = { ad_type: p.format, device_fp: 'vrfy', ad_unit_id: p.ad_unit_id, product_key: p.product_key, placement: key, cat: 'astrology' };
    const imp = { id: iid, bidfloor: 0, secure: 1, ext };
    if (p.format === 'rewarded') {
      imp.video = { mimes: ['video/mp4'], minduration: 5, maxduration: 60, w: 0, h: 0, linearity: 1, skip: 0 };
      ext.reward = 1;
    } else if (p.format === 'native') {
      imp.native = { request: JSON.stringify({ ver: '1.2', assets: [{ id: 1, required: 1, title: { len: 25 } }, { id: 2, required: 1, img: { type: 3, w: 120, h: 120 } }, { id: 3, required: 1, data: { type: 2, len: 90 } }] }) };
    } else {
      imp.banner = { w: 320, h: 50 };
    }
    const body = {
      id: iid, imp: [imp],
      site: { domain: 'dellai.xyz', cat: ['astrology'], page: 'https://www.dellai.xyz/daily-fortune.html' },
      device: { os: 'windows', w: 1920, h: 1080, devicetype: 2, geo: { country: 'CN' }, ip: IP, ua: UA },
      ext: { product_key: p.product_key },
    };
    const r = await fetch(BASE + '/ssp/bid', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': IP }, body: JSON.stringify(body),
    });
    const d = await r.json();
    const sb = d.seatbid || [];
    const bid = sb.length && sb[0].bid && sb[0].bid[0] ? sb[0].bid[0] : null;
    const ok = !!(bid && Number(bid.price) > 0 && Number(bid.crid) > 0);
    const row = { key, format: p.format, ad_unit_id: p.ad_unit_id, ok, price: bid ? bid.price : null, crid: bid ? bid.crid : null, cid: (d.ext && d.ext.cid) || (bid && bid.cid) || null, primary: (d.ext && d.ext.no_bid_reasons && d.ext.no_bid_reasons.primary) || null };
    results.push(row);
    ok ? pass++ : fail++;
    if (!AS_JSON) console.log((ok ? 'PASS' : 'FAIL') + ' ' + key + ' ' + p.format + ' ' + p.ad_unit_id + (ok ? ' price=' + bid.price + ' crid=' + bid.crid + ' cid=' + row.cid : ' primary=' + row.primary));
  }
  if (AS_JSON) console.log(JSON.stringify({ pass, fail, results }, null, 2));
  else console.log('--- ' + pass + ' PASS / ' + fail + ' FAIL ---');
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error('ERR', e.message); process.exit(1); });
