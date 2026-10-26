// 临时：复现 modules_abcd 的探针请求，看完整的 no_bid 原因
(async () => {
  const br = {
    id: 'verify-abcd-1',
    imp: [{ id: 'imp-1', bidfloor: 1, ext: { ad_unit_id: 'au_mvpkl1tfzjfv3o', intent_token: '', ai_signals: { session_turn_count: 14, task_completion_depth: 0.78, content_generation_engagement: 0.85 } } }],
    device: { ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)', ip: '203.0.113.9', geo: { country: '*' } },
    site: { domain: 'dellai.xyz' },
  };
  const r = await fetch('http://127.0.0.1:8080/openrtb2/bid', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(br) });
  const j = await r.json().catch(() => ({}));
  console.log('seatbid:', (j.seatbid || []).length, 'nbr:', j.nbr);
  console.log(JSON.stringify((j.ext && j.ext.no_bid_reasons) || j.ext || {}, null, 1).slice(0, 1200));
})();
