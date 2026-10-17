
// 创意自动化：分析A/B实验表现（闭环分析入口）
app.get('/api/creative-auto/analyze-ab', async (req, res) => {
  try {
    const [abCreatives] = await pool.query(
      "SELECT c.*, " +
      "CASE " +
      "WHEN c.title LIKE '[AB-G1]%' THEN 'AB-G1' " +
      "WHEN c.title LIKE '[AB-G2]%' THEN 'AB-G2' " +
      "WHEN c.title LIKE '[AB-G3]%' THEN 'AB-G3' " +
      "WHEN c.title LIKE '[AB-G4]%' THEN 'AB-G4' " +
      "WHEN c.title LIKE '[AB-G5]%' THEN 'AB-G5' " +
      "ELSE 'OTHER' " +
      "END as ab_group " +
      "FROM creatives c " +
      "WHERE c.title LIKE '[AB-G%' AND c.creative_status IN ('approved', 'pending', 'paused') " +
      "ORDER BY c.id"
    );
    if (!abCreatives.length) {
      return res.json({ analysis: [], message: 'No A/B experiment data found' });
    }
    const groupStats = {};
    for (const c of abCreatives) {
      const grp = c.ab_group || 'OTHER';
      if (!groupStats[grp]) {
        groupStats[grp] = { group: grp, creatives: [], total_impressions: 0, total_clicks: 0, total_conversions: 0, total_spend: 0 };
      }
      groupStats[grp].creatives.push({ id: c.id, title: c.title, format: c.format, status: c.creative_status });
      groupStats[grp].total_impressions += Number(c.impressions) || 0;
      groupStats[grp].total_clicks += Number(c.clicks) || 0;
      groupStats[grp].total_conversions += Number(c.conversions) || 0;
      groupStats[grp].total_spend += Number(c.spend_micros) || 0;
    }
    const analysis = Object.values(groupStats).map(g => {
      const ctr = g.total_impressions > 0 ? g.total_clicks / g.total_impressions : 0;
      const cvr = g.total_clicks > 0 ? g.total_conversions / g.total_clicks : 0;
      const ecpm = g.total_impressions > 0 ? g.total_spend / g.total_impressions : 0;
      return { ...g, ctr: +(ctr * 100).toFixed(2), cvr: +(cvr * 100).toFixed(2), ecpm: +(ecpm / 1000).toFixed(2) };
    });
    let bestGroup = null;
    if (analysis.length > 1) {
      bestGroup = analysis.reduce((best, g) => g.ctr > best.ctr ? g : best, analysis[0]);
      analysis.forEach(g => { g.status = g.group === bestGroup.group ? 'WINNER' : 'UNDERPERFORMING'; });
    } else if (analysis.length === 1) {
      analysis[0].status = 'SINGLE';
      bestGroup = analysis[0];
    }
    res.json({
      ok: true, analysis,
      bestGroup: bestGroup ? { group: bestGroup.group, ctr: bestGroup.ctr } : null,
      message: 'Found ' + analysis.length + ' A/B groups' + (bestGroup ? ', winner: ' + bestGroup.group + ' (CTR ' + bestGroup.ctr + '%)' : '')
    });
  } catch (err) {
    console.error('[/api/creative-auto/analyze-ab] Error:', err);
    res.status(500).json({ error: 'Internal server error', message: err.message });
  }
});
// 创意自动化：监控实验表现并自动暂停表现不佳的素材
app.post('/api/creative-auto/auto-pause', async (req, res) => {
  const { campaign_id, ratio } = req.body || {};
  const cid = Number(campaign_id);
  if (!cid) return res.status(400).json({ error: 'campaign_id required' });
  const pauseRatio = Number(ratio) || 0.5;
  try {
    const creativeAb = require('./creative_ab');
    const pausedCount = await creativeAb.autoPauseUnderperforming(cid, pauseRatio);
    res.json({ ok: true, pausedCount, message: 'Auto-paused ' + pausedCount + ' underperforming creatives' });
  } catch (err) {
    console.error('[/api/creative-auto/auto-pause] Error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});
