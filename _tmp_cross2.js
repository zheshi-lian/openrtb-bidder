// 临时：用库里 dellai.xyz 的每个 AI 原生位逐个打，打印完整拒绝原因
const mysql = require('mysql2/promise');
const AI_SIGNALS = { session_turn_count: 6, task_completion_depth: 0.8, content_generation_engagement: 0.7, session_duration_sec: 420, retry_count: 1, tool_invocation_count: 2, generated_units_bucket: 3, edit_ratio: 0.3, modality: 'text' };
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 2 });
  const [us] = await pool.query(`SELECT ad_unit_id, format, status, review_status FROM ad_units WHERE publisher='dellai.xyz' AND format LIKE 'ai_%'`);
  console.log('广告位：', JSON.stringify(us, null, 0).slice(0, 400));
  for (const u of us.slice(0, 8)) {
    const br = {
      id: 'x_' + Date.now(), site: { domain: 'dellai.xyz', page: 'https://dellai.xyz/', keywords: 'AI写作,效率' },
      imp: [{ id: 'i1', bidfloor: 2, banner: { w: 300, h: 250 }, ext: { cat: 'productivity', ad_type: u.format, ad_unit_id: u.ad_unit_id, ai_signals: AI_SIGNALS } }],
      device: { ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', ip: '223.104.8.7', os: 'desktop', w: 1440, h: 900, geo: { country: 'CN' } },
    };
    const r = await fetch('http://127.0.0.1:8080/ssp/bid', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(br) });
    const j = await r.json().catch(() => ({}));
    const b = ((j.seatbid || [])[0] || {}).bid || [];
    console.log('  ' + u.format.padEnd(10), u.ad_unit_id, '→ seatbid=' + (j.seatbid || []).length,
      'adv=' + ((b[0] && b[0].ext && b[0].ext.advertiser) || '-'),
      '原因=' + JSON.stringify(((j.ext || {}).no_bid_reasons || {}).by_campaign || '').slice(0, 120));
  }
  await pool.end();
})();
