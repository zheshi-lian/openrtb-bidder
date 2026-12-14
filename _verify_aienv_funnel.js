// 一次性验证脚本（不入库）：rewarded S2S 发奖端到端 + drama 解锁 + 转化回传 + 发布方收益对账
// 用法：node _verify_aienv_funnel.js
'use strict';
const fs = require('fs');
const BASE = 'http://127.0.0.1:8080';
const keys = JSON.parse(fs.readFileSync('_aienv_keys.json.secret', 'utf8'));
const log = (...a) => console.log(...a);

function rwBody(unit, id) {
  return JSON.stringify({
    id, at: 2, cur: ['CNY'],
    imp: [{ id: 'imp1', bidfloor: 15, ext: { ad_unit_id: unit, ad_type: 'rewarded', cat: 'ai_coding', device_fp: 'cli-verify' } }],
    site: { domain: keys.domain, page: 'https://' + keys.domain + '/' },
    device: { ua: 'AppLinkCLIDemo/1.0 (terminal)', os: 'Windows', devicetype: 2, w: 1920, h: 1080, geo: { country: 'CN' } },
    user: { id: '' },
  });
}
async function rewardedBid(id) {
  // 探针竞价带 x-test-write：脚本造的胜出不是真实样本（服务端据此落 is_test=1）
  const r = await fetch(BASE + '/ssp/bid', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-test-write': '1' }, body: rwBody('au_mwntfc07glp9an', id) }).then(x => x.json());
  const b = r.seatbid && r.seatbid[0] && r.seatbid[0].bid[0];
  if (!b) throw new Error('rewarded no-fill: ' + JSON.stringify(r).slice(0, 200));
  return { impid: b.impid, cid: b.ext.cid, price: b.price / 1e6, admType: b.ext.adm_type };
}

async function main() {
  // ① 两笔真实 rewarded 成交（各自独立消费）
  const A = await rewardedBid('chkreal-aienv-rw-a');   // 供发奖中继消费
  const B = await rewardedBid('chkreal-aienv-rw-b');   // 供 drama 解锁消费
  log('① rewarded 成交 A:', A.impid, '¥' + A.price + ' CPM cid=' + A.cid, '| B:', B.impid, '¥' + B.price, 'cid=' + B.cid);

  // ② 发奖中继（平台代签 HMAC → /s2s/reward 权威结算）——Origin 必须是发布方自己的域
  const rel = await fetch(BASE + '/api/astro/reward', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://' + keys.domain },
    body: JSON.stringify({ publisher: keys.domain, impid: A.impid, cid: A.cid, watchedMs: 15200, durationMs: 16000, device_fp: 'cli-verify' }),
  }).then(x => x.json());
  log('② 中继结算 A:', JSON.stringify(rel));

  // ③ 重放同一 impid（应被拒：防重放）
  const rel2 = await fetch(BASE + '/api/astro/reward', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://' + keys.domain },
    body: JSON.stringify({ publisher: keys.domain, impid: A.impid, cid: A.cid, watchedMs: 15200, durationMs: 16000, device_fp: 'cli-verify' }),
  }).then(x => x.json());
  log('③ 重放 A（应拒绝）:', JSON.stringify(rel2));

  // ④ 冒名中继（impid 归属校验：publisher 不符应拒）
  const rel3 = await fetch(BASE + '/api/astro/reward', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
    body: JSON.stringify({ publisher: keys.domain, impid: B.impid, cid: B.cid, watchedMs: 15200, durationMs: 16000 }),
  }).then(x => x.json());
  log('④ 冒名来源（应拒 DOMAIN_MISMATCH）:', rel3.reason || JSON.stringify(rel3));

  // ⑤ drama 服务端权益：impid 必须对上近 24h rewarded 真实胜出
  const SID = 'chkreal-aienv-funnel';
  const u1 = await fetch(BASE + '/api/drama/unlock', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sid: SID, drama_id: 'drama-demo-01', episode_id: 2, impid: B.impid }) }).then(x => x.json());
  log('⑤ drama 解锁 B:', JSON.stringify(u1));
  const u2 = await fetch(BASE + '/api/drama/unlock', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sid: SID, drama_id: 'drama-demo-01', episode_id: 3, impid: B.impid }) }).then(x => x.json());
  log('⑤ 重放 B（应 409 IMPID_REPLAY）:', u2.code || JSON.stringify(u2));

  // ⑥ 深度转化回传（track.js *_deep_unlocked 的服务端落点）
  const cv = await fetch(BASE + '/api/track/conversion', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ impid: B.impid, cid: B.cid, publisher: keys.domain, event: 'drama_deep_unlocked' }) }).then(x => x.json()).catch(e => ({ err: e.message }));
  log('⑥ conversion 回传:', JSON.stringify(cv));

  // ⑦ 发布方收益报表（pub_ 密钥；70% 分成逐笔可核 = BD 案例「收益 API 逐分对齐」证据）
  const rep = await fetch(BASE + '/ssp/report?publisher=' + keys.domain + '&days=1', { headers: { 'X-Api-Key': keys.api_key } }).then(x => x.json()).catch(e => ({ err: e.message }));
  const s = JSON.stringify(rep);
  log('⑦ /ssp/report:', s.length > 600 ? s.slice(0, 600) + '…' : s);
}
main().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
