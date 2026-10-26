// 临时：复现 cross_ads 的一次请求，打印完整响应（看 BOT_SIG 是真拦截还是仅告警）
const AI_SIGNALS = { session_turn_count: 8, task_completion_depth: 0.8, content_generation_engagement: 0.7, session_duration_sec: 420, retry_count: 0, tool_invocation_count: 2, generated_units_bucket: 2, edit_ratio: 0.3, modality: 'text' };
(async () => {
  for (const dom of ['aiwriter.demo.app', 'dellai.xyz']) {
    const br = {
      id: 'chkreq_' + Date.now(),
      site: { domain: dom, page: 'https://' + dom + '/', keywords: 'AI写作,效率' },
      imp: [{ id: 'imp1', bidfloor: 2, ext: { cat: 'productivity', ad_type: 'ai_result', ad_unit_id: dom === 'dellai.xyz' ? 'au_mvpkl1ro0726ch' : 'au_mvc4nglxkd9zpk', ai_signals: AI_SIGNALS } }],
      device: { ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', ip: '223.104.8.7', os: 'desktop', w: 1440, h: 900, geo: { country: 'CN' } },
    };
    const r = await fetch('http://127.0.0.1:8080/ssp/bid', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(br) });
    const j = await r.json().catch(() => ({}));
    const b = ((j.seatbid || [])[0] || {}).bid || [];
    console.log('\n' + dom, '→ seatbid=' + (j.seatbid || []).length, 'nbr=' + (j.nbr || '-'), 'price=' + (b[0] && b[0].price));
    console.log('  warnings=' + JSON.stringify((j.ext && j.ext.warnings) || []));
    console.log('  no_bid=' + JSON.stringify((j.ext && j.ext.no_bid_reasons) || {}).slice(0, 300));
  }
})();
