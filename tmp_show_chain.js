const fs = require('fs'), path = require('path');
const BASE = 'http://127.0.0.1:8080';
const SEC = JSON.parse(fs.readFileSync(path.join(__dirname, '.rtb_secret'), 'utf8'));
const H = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + SEC.ADMIN_TOKEN };
const get = p => fetch(BASE + p, { headers: H }).then(r => r.json().catch(() => ({})));
(async () => {
  const r = await get('/api/smb/chain-rank?tenant=verify-chain&period=2026-10');
  console.log('门店数=' + r.stores, '总敞口=¥' + r.total_exposure_cny.toLocaleString(),
    '可挽回=¥' + r.recoverable_cny.toLocaleString(), '订阅总额=¥' + r.total_subscription_cny.toLocaleString(),
    'ROI=' + r.roi + 'x', '后10%=' + r.watch_count, '掉线预警=' + r.offline_alert_count);
  console.log('\n排名前 10：');
  (r.ranking || []).slice(0, 10).forEach(s =>
    console.log('  #' + String(s.rank).padStart(2), s.store.padEnd(10), '敞口 ¥' + String(s.monthly_exposure_cny).padStart(6),
      '订阅 ¥' + s.subscription_cny, 'ROI ' + s.roi + 'x', (s.offline_alert ? '[掉线预警]' : ''), (s.watch ? '[后10%]' : '')));
  const s0 = (r.ranking || [])[0];
  console.log('\n第 1 名门店的明细（' + s0.store + '）：');
  (s0.top_issues || []).forEach(it => {
    console.log('  · ' + it.name + ' — ¥' + it.money + '/月');
    console.log('    判定：' + it.finding);
    console.log('    公式：' + it.formula);
    console.log('    依据：' + it.basis);
    console.log('    参数：' + JSON.stringify(it.params));
    console.log('    证据：' + it.evidence.camera + ' | ' + it.evidence.rule + ' | ' + it.evidence.clip_id);
    console.log('    动作：' + it.action);
  });
  const last = (r.ranking || []).slice(-1)[0];
  console.log('\n末位门店（对照）：' + last.store + ' 敞口 ¥' + last.monthly_exposure_cny);
})();
