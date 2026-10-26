// 临时：对比 rewarded / ai_task / ai_reward 三种形态在 dellai.xyz 上的成交与 ext.rw 令牌
const AI = { session_turn_count: 9, task_completion_depth: 0.88, content_generation_engagement: 0.75, session_duration_sec: 540, retry_count: 0, tool_invocation_count: 2, generated_units_bucket: 2, edit_ratio: 0.2, modality: 'text' };
const CASES = [
  ['rewarded', 'au_mvpjdnps6bcs96', { video: { w: 1080, h: 1920, mimes: ['video/mp4'] } }],
  ['ai_task', 'au_mvpkl1tfzjfv3o', { banner: { w: 300, h: 250 } }],
  ['ai_reward', 'au_mvpkl1tfzjfv3o', { banner: { w: 300, h: 250 } }],
];
(async () => {
  for (const [fmt, au, media] of CASES) {
    const br = {
      id: 'rw_' + Date.now(), at: 2, cur: ['CNY'],
      site: { domain: 'dellai.xyz', page: 'https://dellai.xyz/x', keywords: 'AI工具,效率' },
      device: { ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) AppleWebKit/605.1.15 Mobile/15E148', ip: '223.104.8.7', os: 'iOS', w: 390, h: 844, geo: { country: 'CN' } },
      imp: [{ id: 'rwimp_' + Date.now(), bidfloor: 2, ...media, ext: { cat: 'productivity', ad_type: fmt, ad_unit_id: au, ai_signals: AI } }],
    };
    const r = await fetch('http://127.0.0.1:8080/ssp/bid', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(br) });
    const j = await r.json().catch(() => ({}));
    const b = (((j.seatbid || [])[0] || {}).bid || [])[0] || {};
    console.log('\n' + fmt.padEnd(10), 'seatbid=' + (j.seatbid || []).length, 'nbr=' + (j.nbr || '-'),
      'price=' + (b.price || '-'), 'ext键=' + Object.keys(b.ext || {}).join(','),
      'rw=' + (b.ext && b.ext.rw ? '有' : '无'));
  }
})();
