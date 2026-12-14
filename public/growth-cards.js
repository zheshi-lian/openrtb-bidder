/* growth-cards.js —— 「AI 增长优化」各三级页共用的卡片逻辑（唯一实现处）
 *
 * 为什么抽出来：增长优化的 6 项内容原先是 analytics.html 一个页面里的 6 张卡片，
 * 靠"页内 tab/看板设置"切换。用户要求把它们做成【三级控制台】——每项一个独立页面，
 * 从目录 pill 直接进。卡片逻辑只有一份，放在这里共享，避免复制出 6 份会漂移的副本。
 *
 * 纪律（都是踩过的坑）：
 *   ① 每个 load 函数都必须判空（卡片不在本页时直接 return）。
 *      曾经 loadDelivery 直接 $('totalImp').textContent，卡片迁走后整函数抛错，
 *      连带同一函数里的投放监控与检查清单一起不刷新。
 *   ② boot 只加载本页声明的卡片；60 秒自动刷新也只刷这些，不重复请求别的接口。
 *   ③ 维度选择沿用 localStorage['adv_dims_' + scope]，与 /adv-report.html 共用同一份，
 *      跨页面不丢选择。
 */
(function () {
  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function qs(k) { try { return new URLSearchParams(location.search).get(k) || ''; } catch (e) { return ''; } }

  // ── ① 我的概览 ─────────────────────────────────────────────
  async function loadOverview() {
    var ov = $('overview'); if (!ov) return;
    var roleNow = (window.Auth && Auth.role ? Auth.role() : '') || '';
    if (roleNow === 'publisher') {
      ov.textContent = '「我的概览」是广告主视角：当前是开发者身份，你的收益数据请到 收益报表 /publisher_report.html 查看。';
      return;
    } else if (roleNow === 'admin') {
      ov.textContent = '「我的概览」按广告主作用域统计：当前是管理员身份，平台全局数据请到 运营控制台 /console.html；要看某个广告主的概览，请用该广告主账号登录。';
      return;
    } else if (!roleNow) {
      ov.textContent = '「我的概览」按广告主作用域统计：请先用广告主账号登录（当前未登录）。';
      return;
    }
    try {
      const r = await fetch('/api/advertiser/me');
      const d = await r.json().catch(function () { return null; });
      if (!d || !d.stats) { ov.textContent = '我的概览加载失败：接口无数据'; return; }
      const pend = (d.campaigns || []).filter(c => c.review_status === 'pending').length;
      // 2026-12-04 P0：近 7 天与报表/数据台/洞察同源（/api/advertiser/me 的 last7d
      // 由 adv_kpi 聚合）；累计只作为附加信息单列，不再和「近 7 天」混成一行。
      const l7 = d.last7d || d.stats;
      const st = d.stats || {};
      const why = (!l7.impressions)
        ? ('　※ 曝光为 0 的原因：' + (pend ? (pend + ' 个计划「待审核」（审核在运营审核台 /review.html）') : '计划已可投') +
           '；账户余额为 0 时整户不参拍（先到「账户」页充值）')
        : '';
      ov.textContent = '近 7 天（与报表同口径）→ 曝光 ' + l7.impressions +
        '｜花费 ¥' + (+(l7.spent_cny || 0)).toFixed(2) +
        '｜点击 ' + (l7.clicks || 0) + '｜转化 ' + (l7.conversions || 0) +
        '｜CTR ' + (+(l7.ctr || 0)).toFixed(2) + '%' +
        '｜ROAS ' + (l7.spent_cny ? (+l7.roas).toFixed(2) : '0.00') +
        '　·　计划 ' + (d.campaigns || []).length +
        '｜累计曝光 ' + (st.impressions || 0) + '｜累计花费 ¥' + (+(st.spent_cny || 0)).toFixed(2) + why;
    } catch (e) { ov.textContent = '我的概览加载失败：' + e.message; }
  }

  // ── ② 分维度效果看板（维度芯片多选交叉）─────────────────────
  const DIMS = [
    { k: 'creative', t: '素材' }, { k: 'campaign', t: '计划' }, { k: 'geo', t: '地域' },
    { k: 'os', t: '系统' }, { k: 'device', t: '设备' }, { k: 'model', t: '机型' },
    { k: 'format', t: '形态' }, { k: 'unit', t: '广告单元' }, { k: 'publisher', t: '媒体' },
    { k: 'hour', t: '时段' }, { k: 'day', t: '日期' }
  ];
  const MAX_DIMS = 3;
  function scopeOf() { return (window.Auth && Auth.scope ? Auth.scope() : '') || ''; }
  function getSelectedDims() {
    try {
      const s = localStorage.getItem('adv_dims_' + scopeOf());
      if (s) { const a = JSON.parse(s); if (Array.isArray(a) && a.length) return a; }
    } catch (e) {}
    return ['creative', 'campaign'];
  }
  function renderDimChips() {
    const box = $('dimChips'); if (!box) return;
    box.innerHTML = '';
    const cur = getSelectedDims();
    DIMS.forEach(d => {
      const el = document.createElement('span');
      el.className = 'chip' + (cur.includes(d.k) ? ' on' : '');
      el.textContent = d.t;
      el.onclick = function () { toggleDim(d.k); };
      box.appendChild(el);
    });
  }
  function toggleDim(k) {
    let cur = getSelectedDims();
    if (cur.includes(k)) cur = cur.filter(x => x !== k);
    else {
      if (cur.length >= MAX_DIMS) { if (window.UI && UI.toast) UI.toast('最多交叉 ' + MAX_DIMS + ' 个维度，已移除最早一个', 'warn'); cur.shift(); }
      cur.push(k);
    }
    try { localStorage.setItem('adv_dims_' + scopeOf(), JSON.stringify(cur)); } catch (e) {}
    renderDimChips(); loadPerf();
  }
  function perfQuery() {
    const dims = getSelectedDims();
    const days = ($('perfDays') && $('perfDays').value) || '7';
    const tz = ($('perfTz') && $('perfTz').value) || '';
    const cid = qs('cid');
    return 'dims=' + encodeURIComponent(dims.join(',')) + '&days=' + days +
      (tz ? ('&tz=' + encodeURIComponent(tz)) : '') + (cid ? ('&campaign_id=' + encodeURIComponent(cid)) : '');
  }
  async function loadPerf() {
    const box = $('perfBox'); if (!box) return;
    const dims = getSelectedDims();
    box.innerHTML = '加载中…';
    try {
      const r = await fetch('/api/advertiser/performance?' + perfQuery());
      const d = await r.json().catch(function () { return {}; });
      if (!r.ok || d.error) { box.textContent = '加载失败：' + (d.error || ('HTTP ' + r.status)); return; }
      const t = d.total || {};
      const head = '合计 → 曝光 ' + t.impressions + '｜花费 ¥' + (+(t.spend_cny || 0)).toFixed(2) +
        '｜点击 ' + t.clicks + '｜转化 ' + t.conversions + '｜GMV ¥' + (+(t.gmv_cny || 0)).toFixed(2) +
        '｜ROAS ' + (t.spend_cny ? (+(t.gmv_cny / t.spend_cny)).toFixed(2) : '0.00');
      const rows = (d.items || []).map(x => '<tr>' +
        '<td>' + x.key + (x.creative_title ? (' <span style="color:#7f8c8d">' + x.creative_title + '</span>') : '') +
        (x.fatigue != null ? (' <span style="color:' + (x.fatigue > 0.5 ? '#e74c3c' : '#f0ad4e') + '">疲劳' + ((+x.fatigue * 100).toFixed(0)) + '%</span>') : '') + '</td>' +
        '<td>' + x.impressions + '</td><td>' + x.clicks + '</td><td>' + x.conversions + '</td>' +
        '<td>¥' + (+x.spend_cny).toFixed(2) + '</td><td>' + x.ctr + '%</td><td>' + x.cvr + '%</td>' +
        '<td>¥' + (+x.cpc_cny).toFixed(2) + '</td><td>¥' + (+x.cpa_cny).toFixed(2) + '</td>' +
        '<td>¥' + (+x.cpm_cny).toFixed(2) + '</td><td><b>' + (+x.roas).toFixed(2) + '</b></td></tr>').join('');
      const freq = (d.frequency || []).length
        ? ('<div class="hint" style="margin-top:8px">频次分布（曝光次数 → 用户数）：' +
           d.frequency.map(f => f.freq + '次:' + f.users).join(' · ') + '</div>')
        : '';
      const cidNote = qs('cid') ? ('<span style="color:#c4b5fd"> · 已按计划 #' + qs('cid') + ' 过滤</span>') : '';
      const tzNote = (d.tz ? ('<span style="color:#9aa0ad"> · 时区 ' + d.tz + '</span>') : '');
      box.innerHTML = '<div class="hint">' + head + cidNote + tzNote + '</div>' +
        '<table style="margin-top:8px"><thead><tr><th>按' + (d.dim_label || dims.join('×')) + '</th><th>曝光</th><th>点击</th><th>转化</th>' +
        '<th>花费</th><th>CTR</th><th>CVR</th><th>CPC</th><th>CPA</th><th>CPM</th><th>ROAS</th></tr></thead><tbody>' +
        (rows || '<tr><td colspan="11" class="hint">暂无数据（需要有已通过审核的计划 + 账户余额，才会参拍产生曝光）</td></tr>') +
        '</tbody></table>' + freq;
    } catch (e) { box.textContent = '加载失败：' + e.message; }
  }
  function exportCsv() {
    const url = '/api/advertiser/performance?format=csv&' + perfQuery();
    const a = document.createElement('a'); a.href = url; a.download = '';
    document.body.appendChild(a); a.click(); a.remove();
  }

  // ── ③ 投放监控 + 投放检查清单 ───────────────────────────────
  async function loadDelivery() {
    var monTs = $('monTs');
    var checklist = $('checklist');
    if (!monTs && !checklist) return;   // 本页没有这两张卡就别请求
    let d = null;
    try {
      const r = await fetch('/api/advertiser/me');
      d = await r.json().catch(function () { return null; });
    } catch (e) { d = null; }
    if (!d || !d.stats) {
      if (checklist) checklist.innerHTML = '<li class="no">⚠ 加载失败：请先登录广告主账号</li>';
      return;
    }
    if (monTs) monTs.textContent = '最后更新 ' + new Date().toLocaleTimeString();
    if ($('totalImp')) $('totalImp').textContent = (d.stats.impressions || 0).toLocaleString();
    if ($('totalClick')) $('totalClick').textContent = (d.stats.clicks || 0).toLocaleString();
    if ($('totalSpend')) $('totalSpend').textContent = '¥' + (+(d.stats.spent_cny || 0)).toFixed(2);
    if ($('totalCvr')) $('totalCvr').textContent = (d.stats.conversions || 0).toLocaleString();
    if (!checklist) return;
    checklist.innerHTML = '';
    const checks = [];
    const camps = d.campaigns || [];
    // 清单不能只看"有曝光"：审核、素材、归因、落地页、App ID、品类匹配任一缺失都会 0 曝光。
    // 这里并行取素材库与账号级归因配置，失败不阻塞主清单（按计划字段兜底）。
    // 2026-12-04 P1：归因「已配置」≠「已打通」。清单和下方转化自检必须同一口径，
    // 不再凭 mmp.partner 就打 ✓ —— 否则填了 AppsFlyer 但 Postback 未贴也全绿。
    let creatives = [], mmp = null, convReadiness = null;
    try {
      const [rc, rm, rr] = await Promise.all([
        fetch('/api/creatives').then(function (r) { return r.json(); }).catch(function () { return []; }),
        fetch('/api/mmp/config').then(function (r) { return r.json(); }).catch(function () { return null; }),
        fetch('/api/campaign/conversion-readiness').then(function (r) { return r.json(); }).catch(function () { return null; })
      ]);
      creatives = Array.isArray(rc) ? rc : [];
      mmp = rm;
      convReadiness = rr;
    } catch (e) {}
    if (camps.length > 0) checks.push({ ok: true, text: '✓ 已创建投放计划 (' + camps.length + ' 个)' });
    else checks.push({ ok: false, text: '✗ 未创建投放计划 → <a href="/campaigns.html" style="color:#c4b5fd">去创建</a>' });
    const approvedCamp = camps.filter(c => c.review_status === 'approved');
    if (approvedCamp.length > 0) checks.push({ ok: true, text: '✓ 计划已审核通过 (' + approvedCamp.length + ' 个)' });
    else if (camps.length > 0) checks.push({ ok: false, text: '⏳ 计划待审核 → 联系平台运营审核' });
    const approvedCreative = creatives.filter(c => c.creative_status === 'approved');
    const boundCreative = approvedCamp.some(function (c) { return c.creative_id > 0 || Number(c.has_creative) === 1; });
    if (approvedCreative.length > 0 || boundCreative) {
      checks.push({ ok: true, text: '✓ 已有可用素材' + (approvedCreative.length ? ('（' + approvedCreative.length + ' 个已通过）') : '（计划已绑定素材，审核状态以素材库为准）') });
    } else {
      checks.push({ ok: false, text: '⚠ 没有已通过素材 / 计划未绑定素材 → <a href="/adv-media.html" style="color:#c4b5fd">去素材库</a>' });
    }
    // 三态：已打通（有真实回传）> 管道就绪但待首条回传 > 仅填了配置。
    // 只填 AppsFlyer 不算打通：preflight.ready 只证明配置齐全，不是收到回传。
    const convConfigured = !!(convReadiness && convReadiness.preflight && convReadiness.preflight.ready === true);
    const obs = (convReadiness && convReadiness.observed) || {};
    const convVerified = convConfigured && ((Number(obs.conversions_30d) || 0) > 0 || (Number(obs.mmp_conversions_30d) || 0) > 0);
    const attrConfigured = !!(mmp && (mmp.partner || mmp.provider)) ||
      approvedCamp.some(function (c) { return c.attribution_partner && c.attribution_partner !== ''; }) ||
      approvedCamp.some(function (c) { return (c.promotion_type === 'web' || (!c.promotion_type && !c.app_id)) && c.conversion_event; });
    if (convVerified) checks.push({ ok: true, text: '✓ 转化信号已打通（已收到真实回传，ROAS 口径成立）' });
    else if (convConfigured) checks.push({ ok: false, text: '⚠ 转化管道已配置，但近 30 天没有真实回传 → <a href="/adv-attribution.html" style="color:#c4b5fd">贴 Postback URL 并核对双通道对账</a>；首条回来前 ROAS 不成立' });
    else if (attrConfigured) checks.push({ ok: false, text: '⚠ 归因仅「已配置」、管道未就绪 → <a href="/adv-attribution.html" style="color:#c4b5fd">补齐 Postback URL 并核对双通道对账</a>' });
    else checks.push({ ok: false, text: '⚠ 未配置归因 / 转化事件 → <a href="/adv-account.html#sec-attribution" style="color:#c4b5fd">去配置</a>（Web 可先用第一方）' });
    const landingReady = approvedCamp.some(function (c) { return /^https?:\/\//i.test(c.landing_url || ''); });
    if (landingReady) checks.push({ ok: true, text: '✓ 落地页已填写（发布前请确认可访问）' });
    else checks.push({ ok: false, text: '⚠ 计划缺少 http(s) 落地页 → 编辑计划补全' });
    const appCamp = approvedCamp.filter(function (c) { return c.promotion_type === 'app' || (!c.promotion_type && !!c.app_id); });
    const appIdMissing = appCamp.filter(function (c) { return !c.app_id; });
    if (!appCamp.length) checks.push({ ok: true, text: '✓ Web 推广：无需 App ID / SKAN' });
    else if (!appIdMissing.length) checks.push({ ok: true, text: '✓ App 标识已配置 (' + appCamp.length + ' 个 App 计划)' });
    else checks.push({ ok: false, text: '⚠ ' + appIdMissing.length + ' 个 App 计划缺 App ID / 包名 → 编辑补全' });
    const catReady = approvedCamp.some(function (c) { return c.app_category && c.app_category !== '*'; });
    if (catReady) checks.push({ ok: true, text: '✓ 品类已选择（按 imp.ext.cat 精确匹配）' });
    else checks.push({ ok: false, text: '⚠ 品类未选择 / 为 *：品类不匹配会直接 0 曝光 → 编辑计划选择品类' });
    const bal = Number(d.profile && d.profile.balance_cny) || 0;
    if (bal > 0) checks.push({ ok: true, text: '✓ 账户余额充足 (¥' + bal.toFixed(2) + ')' });
    else checks.push({ ok: false, text: '⚠ 账户余额不足 → <a href="/adv-account.html" style="color:#c4b5fd">去充值</a>' });
    const imp = d.stats.impressions || 0;
    const allSandbox = approvedCamp.length > 0 && approvedCamp.every(function (c) { return Number(c.is_test) === 1; });
    if (imp > 0) checks.push({ ok: true, text: '✓ 广告正在投放中 (已曝光 ' + imp.toLocaleString() + ' 次)' });
    else if (allSandbox) checks.push({ ok: false, text: '⚠ 暂无曝光：当前计划均为沙箱，先切生产 / 完成账号授权' });
    else checks.push({ ok: false, text: '⚠ 暂无曝光 → 依次检查素材审核、落地页可访问、品类匹配、账户余额' });
    checks.forEach(c => {
      const li = document.createElement('li');
      li.className = c.ok ? 'ok' : 'no';
      li.innerHTML = c.text;
      checklist.appendChild(li);
    });
  }

  // ── ④ LTV / 留存 Cohort ───────────────────────────────────
  async function loadCohort() {
    const tb = document.querySelector('#cohortTbl tbody'); if (!tb) return;
    const metric = ($('cohortMetric') && $('cohortMetric').value) || 'conversion';
    try {
      const d = await (await fetch('/api/advertiser/cohort?metric=' + metric)).json();
      if (!d.matrix || !d.matrix.length) {
        // 空表必须说清原因：是"客户没接事件"还是"真的没有数据"，否则会被当成平台故障
        const why = (d.note ? esc(d.note) : '暂无转化/曝光数据，无法构建 Cohort');
        tb.innerHTML = '<tr><td colspan="8">' + why + '</td></tr>';
        if ($('cohortHint')) $('cohortHint').textContent =
          d.ltv_fallback ? ('已降级：' + (d.fallback_chain || []).join(' → ') + ' → ' + d.metric) : '';
        const cv = $('cohortCurve'); if (cv) cv.innerHTML = '';
        return;
      }
      tb.innerHTML = d.matrix.map(r => '<tr><td>' + r.cohort_day + '</td><td>' + r.size + '</td>' +
        '<td>' + r.d0 + '%</td><td>' + r.d1 + '%</td><td>' + r.d2 + '%</td>' +
        '<td>¥' + (+r.eCPI_cny).toFixed(3) + '</td><td>¥' + (+r.ltv_cny).toFixed(3) + '</td><td>' + r.roas + '</td></tr>').join('');
      if ($('cohortHint')) $('cohortHint').textContent =
        'metric=' + (d.metric || metric) + '（D1=激活后第1日仍活跃占比；eCPI=获客成本/用户，LTV=该批用户贡献GMV/用户，ROAS=LTV÷eCPI）' +
        (d.note ? ' ｜ ' + d.note : '');
      renderCohortCurve(d.matrix);
    } catch (e) { tb.innerHTML = '<tr><td colspan="8">加载失败：' + (e && e.message || e) + '</td></tr>'; }
  }
  function renderCohortCurve(matrix) {
    const box = $('cohortCurve'); if (!box) return;
    box.innerHTML = matrix.map(r => {
      const bars = [['D1', r.d0], ['D7', r.d1], ['D28', r.d2]].map(function (pair) {
        const lab = pair[0], v = pair[1];
        const h = Math.max(2, Math.min(100, Number(v) || 0) / 100 * 70);
        return '<div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:2px">' +
          '<div style="height:' + h + 'px;width:70%;background:linear-gradient(180deg,#8b5cf6,#6d28d9);border-radius:3px 3px 0 0"></div>' +
          '<span>' + lab + ' ' + v + '%</span></div>';
      }).join('');
      return '<div style="flex:1;min-width:120px"><div style="font-size:11px;color:#c8ccd6;margin-bottom:4px">' +
        r.cohort_day + '（n=' + r.size + '）</div><div style="display:flex;gap:4px;height:80px;align-items:flex-end">' + bars + '</div></div>';
    }).join('');
  }

  // ── ⑤ AI 任务完成深度 → 转化率 相关性 ──────────────────────
  async function loadCorrelation() {
    var box = $('corrConclusion'); if (!box) return;
    var days = ($('corrDays') && $('corrDays').value) || '30';
    var hint = $('corrHint');
    var d = null;
    try { d = await (await fetch('/api/advertiser/correlation?days=' + days)).json(); }
    catch (e) { box.textContent = '加载失败：' + (e && e.message || e); return; }
    if (!d || d.ok === false) { box.textContent = '加载失败：' + ((d && d.error) || '未知错误'); return; }
    if (hint) hint.textContent = d.insufficient ? '样本不足，不下结论' : ('口径：' + days + ' 天 · 来源=规则');
    box.innerHTML = '<b style="color:#c8ccd6">结论：</b>' + esc(d.conclusion || '');
    var meta = $('corrMeta');
    if (meta) {
      var c = d.correlation || {};
      var rc = (c.r == null) ? '—' : c.r;
      meta.innerHTML =
        chip('有AI特征曝光', d.total_impressions) + chip('转化', d.total_conversions) + chip('Pearson r', rc) +
        '<div style="border:1px solid var(--line);border-radius:8px;padding:8px 12px;background:#12141a;min-width:120px">' +
        '<div style="font-size:11px;color:#9aa0ad">门槛</div><div style="font-size:13px;color:#eceef2">曝光≥' + d.min_impressions + ' 且 转化≥' + d.min_conversions + '</div></div>';
      function chip(n, v) {
        return '<div style="border:1px solid var(--line);border-radius:8px;padding:8px 12px;background:#12141a;min-width:110px">' +
          '<div style="font-size:11px;color:#9aa0ad">' + n + '</div><div style="font-size:16px;color:#eceef2">' + v + '</div></div>';
      }
    }
    var tb = $('corrBody');
    if (tb) {
      tb.innerHTML = (d.buckets || []).map(function (b) {
        return '<tr><td>' + esc(b.range) + '</td><td>' + b.impressions + '</td><td>' + b.conversions + '</td><td>' + b.cvr + '%</td></tr>';
      }).join('') || '<tr><td colspan="4" class="hint">无数据</td></tr>';
    }
  }

  // ── ⑥ AI 增长洞察 ─────────────────────────────────────────
  // 展示顺序固定为「一句结论 → KPI 环比 → 异常与归因 → 建议」：
  // 看板使用者要的第一件事是"发生了什么"，第二件才是"我该做什么"。
  async function loadInsights() {
    const box = $('insConclusion'); if (!box) return;
    const days = ($('insDays') && $('insDays').value) || '7';
    let d = null;
    try { d = await (await fetch('/api/advertiser/insights?days=' + days)).json(); }
    catch (e) { box.textContent = '加载失败：' + (e && e.message || e); return; }
    if (!d || d.ok === false) { box.textContent = '加载失败：' + ((d && d.error) || '未知错误'); return; }
    const hint = $('insHint');
    if (hint) hint.textContent = '口径：环比前 ' + days + ' 天 · 结论来源=' + (d.source === 'llm' ? 'LLM' : '规则') + (d.insufficient ? ' · 样本不足' : '');
    box.innerHTML = '<b style="color:#c8ccd6">结论：</b>' + esc(d.conclusion || d.rule_conclusion || '');

    const k = d.kpis || {}; const dl = d.deltas || {};
    const kpiBox = $('insKpis');
    if (kpiBox) {
      const items = [['曝光', 'impressions', k.impressions], ['点击', 'clicks', k.clicks], ['CTR', 'ctr', (k.ctr || 0) + '%'],
        ['转化', 'conversions', k.conversions], ['CVR', 'cvr', (k.cvr || 0) + '%'], ['消耗', 'spend_cny', '¥' + (k.spend_cny || 0)],
        ['eCPM', 'cpm', '¥' + (k.cpm || 0)], ['ROAS', 'roas', k.roas || 0]];
      kpiBox.innerHTML = items.map(function (it) {
        const n = it[0], key = it[1], v = it[2];
        const dp = (dl[key] == null) ? null : Number(dl[key]);
        const arrow = (dp == null || !isFinite(dp)) ? '' :
          (' <span style="color:' + (dp >= 0 ? '#34d399' : '#f87171') + '">' + (dp >= 0 ? '↑' : '↓') + Math.abs(dp).toFixed(1) + '%</span>');
        return '<div style="border:1px solid var(--line);border-radius:8px;padding:8px 12px;background:#12141a;min-width:110px">' +
          '<div style="font-size:11px;color:#9aa0ad">' + n + '</div>' +
          '<div style="font-size:16px;color:#eceef2">' + v + arrow + '</div></div>';
      }).join('');
    }
    const an = $('insAnomaly');
    if (an) {
      const list = d.anomalies || [];
      an.innerHTML = list.length
        ? ('<div style="margin:6px 0;font-size:12px;color:#c8ccd6">异常指标：' +
           list.map(a => '<span style="display:inline-block;margin-right:8px;padding:2px 8px;border-radius:10px;background:rgba(248,113,113,.13);color:#f87171">' +
             esc(a.metric) + ' ' + a.delta_pct + '%</span>').join('') + '</div>')
        : '';
    }
    const at = $('insAttr');
    if (at) {
      const keys = Object.keys(d.attribution || {});
      at.innerHTML = keys.map(m => {
        const rows = (d.attribution[m] || []).map(x =>
          '<div style="font-size:12px;color:#9aa0ad;line-height:1.7">· ' + esc(x.dim || '') + '=' + esc(x.value || '') +
          '，贡献 ' + x.contribution_pct + '%（' + esc(x.evidence || '') + '）</div>').join('');
        return rows ? ('<div style="margin:8px 0"><div style="font-size:12px;color:#c8ccd6">' + esc(m) + ' 下跌归因（Top3）</div>' + rows + '</div>') : '';
      }).join('');
    }
    const sg = $('insSug');
    if (sg) {
      const list = d.suggestions || [];
      const color = { P0: '#f87171', P1: '#fbbf24', P2: '#c4b5fd' };
      sg.innerHTML = '<div style="font-size:12px;color:#c8ccd6;margin-top:8px">建议动作</div>' +
        list.map((s, i) => '<div style="border:1px solid var(--line);border-radius:8px;padding:8px 10px;margin:6px 0;background:#12141a">' +
          '<div><span style="color:' + (color[s.priority] || '#c4b5fd') + ';font-weight:600">' + esc(s.priority || '') + '</span> ' +
          '<b style="color:#eceef2">' + esc(s.title || '') + '</b></div>' +
          '<div style="font-size:12px;color:#c8ccd6;margin-top:4px">动作：' + esc(s.action || '') + '</div>' +
          '<div style="font-size:12px;color:#9aa0ad">理由：' + esc(s.reason || '') + '</div>' +
          (s.evidence ? '<div style="font-size:11px;color:#64748b">证据：' + esc(s.evidence) + '</div>' : '') +
          // 2026-10-24 闭环补断：每条建议带服务端下发的可执行深链（洞察→执行最后一公里）
          ((s.link || s.apply_action) ? '<div style="margin-top:6px">' : '') +
          (s.link ? '<a href="' + esc(s.link) + '" style="display:inline-block;padding:5px 12px;font-size:12px;border-radius:8px;border:1px solid rgba(167,139,250,.4);color:#c4b5fd;text-decoration:none">' + esc(s.link_text || '去处理 →') + '</a>' : '') +
          // 五刀·① 写回路（2026-10-24）：apply_action 由 insights.js 白名单下发（仅"调预算能解决"的建议），
          // 点"预览执行"→ dry_run 看引擎打算怎么调 → 二次确认才真改。不可执行的建议不硬造按钮。
          (s.apply_action ? ' <button data-apply="' + i + '" style="padding:5px 12px;font-size:12px;border-radius:8px;border:1px solid rgba(52,211,153,.5);color:#34d399;background:transparent;cursor:pointer;margin-left:6px">⚡预览执行</button>' : '') +
          ((s.link || s.apply_action) ? '</div>' : '') +
          '<div id="applyOut' + i + '" style="margin-top:6px"></div>' +
          '</div>').join('');
      // 绑定执行按钮：同一张卡内完成 预览 → 确认 → 回执，不离页
      list.forEach((s, i) => {
        const btn = sg.querySelector('[data-apply="' + i + '"]');
        if (!btn) return;
        btn.onclick = async function () {
          const out = $('applyOut' + i); if (!out) return;
          const confirming = btn.dataset.confirm === '1';
          btn.disabled = true; btn.textContent = confirming ? '执行中…' : '预览中…';
          try {
            const r = await (await fetch('/api/advertiser/insights/apply', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ action: s.apply_action, dry_run: !confirming, confirm: confirming }),
            })).json();
            if (r.error) { out.innerHTML = '<div style="color:#f87171;font-size:12px">' + esc(r.error) + (r.hint ? '——' + esc(r.hint) : '') + '</div>'; btn.dataset.confirm = ''; btn.textContent = '⚡预览执行'; return; }
            const res = r.result || {}, ch = res.changes || [], sk = res.skipped || [];
            if (!confirming) {
              let h = '<div style="border:1px solid rgba(251,191,36,.4);border-radius:8px;padding:8px 10px;background:rgba(251,191,36,.05);font-size:12px;line-height:1.8">';
              if (ch.length) {
                h += '<div style="color:#fbbf24;font-weight:600">预览：引擎将做以下调整（尚未生效）</div>' +
                  ch.map(c => '· 计划 #' + c.campaign_id + ' ' + (c.action === 'SCALE_UP' ? '扩量' : '止损') +
                    ' ¥' + Number(c.from).toFixed(2) + ' → ¥' + Number(c.to).toFixed(2) + '（ROAS ' + c.roas + ' / 目标 ' + c.target_roas + '）').join('<br>');
              } else {
                h += '<div style="color:#9aa0ad">预览：本轮没有可执行的调整' + (sk.length ? '——跳过 ' + sk.length + ' 条（' + esc(sk[0].reason || '') + '…）' : '') + '</div>';
              }
              h += '<div style="color:#64748b;font-size:11px;margin-top:4px">审计 #' + r.audit_id + '（dry_run）</div></div>';
              out.innerHTML = h;
              if (ch.length) { btn.dataset.confirm = '1'; btn.textContent = '✓ 确认执行（真改预算）'; }
              else { btn.dataset.confirm = ''; btn.textContent = '⚡预览执行'; }
            } else {
              out.innerHTML = '<div style="border:1px solid rgba(52,211,153,.4);border-radius:8px;padding:8px 10px;background:rgba(52,211,153,.06);font-size:12px;line-height:1.8">' +
                '<div style="color:#34d399;font-weight:600">已执行：' + (res.changed || 0) + ' 条调整写入审计</div>' +
                (Array.isArray(ch) ? ch.slice(0, 5).map(c => '· 计划 #' + c.campaign_id + ' ¥' + Number(c.from).toFixed(2) + ' → ¥' + Number(c.to).toFixed(2)).join('<br>') : '') +
                '<div style="color:#64748b;font-size:11px;margin-top:4px">回执：审计 #' + r.audit_id + ' · 明细见 <a href="/growth-workbench.html#zoneC" style="color:#c4b5fd">目标工作台 · 执行回执</a></div></div>';
              btn.dataset.confirm = ''; btn.textContent = '⚡预览执行';
            }
          } catch (e) {
            out.innerHTML = '<div style="color:#f87171;font-size:12px">失败：' + esc(e.message || e) + '</div>';
            btn.dataset.confirm = ''; btn.textContent = '⚡预览执行';
          } finally { btn.disabled = false; }
        };
      });
    }
    // 预算自动调优预览（2026-10-24）：洞察给出方向后，当场看"引擎打算怎么调"——
    // dry_run 只预览不改预算；确认执行在 campaigns.html 侧完成。广告主自助闭环的写回路。
    renderTune(d);
  }

  // 预算调优预览：按钮 + 结果区（仅 growth-insights.html 挂了 #insTune 时才出现）
  async function renderTune(insight) {
    const box = $('insTune'); if (!box) return;
    const canTune = insight && !insight.insufficient && (insight.kpis && Number(insight.kpis.spend_cny) > 0);
    box.innerHTML = '<div style="font-size:12px;color:#c8ccd6;margin-top:10px">预算自动调优</div>' +
      '<div style="font-size:11.5px;color:#9aa0ad;line-height:1.7;margin:4px 0 8px">' +
      'ROAS 达标自动扩量、不达标自动止损（每次 ±10%~50% 阶梯，日 ROAS 不稳定时只走最小档）。' +
      (canTune ? '' : '当前样本/消耗不足，预览会显示跳过原因——这本身就是诊断。') + '</div>' +
      '<button id="insTuneBtn" class="btn g" style="padding:6px 14px;font-size:12px;border-radius:8px">预览引擎调优建议（dry_run，不改预算）</button>' +
      '<div id="insTuneOut" style="margin-top:8px"></div>';
    const btn = $('insTuneBtn');
    if (btn) btn.onclick = async function () {
      const out = $('insTuneOut');
      btn.disabled = true; btn.textContent = '预览中…';
      out.textContent = '';
      try {
        const r = await (await fetch('/api/advertiser/budget-tune/run', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ dry_run: true }),
        })).json();
        if (r && r.ok === false) { out.innerHTML = '<span style="color:#f87171;font-size:12px">' + esc(r.error || '预览失败') + '</span>'; return; }
        const ch = (r && r.changes) || [], sk = (r && r.skipped) || [];
        let html = '<div style="font-size:12px;color:#9aa0ad">检查 ' + (r.checked || 0) + ' 条计划 · 建议调整 ' + ch.length + ' 条 · 跳过 ' + sk.length + ' 条' +
          (r.dry_run ? '（预览模式，未修改任何预算）' : '') + '</div>';
        ch.forEach(c => {
          html += '<div style="border:1px solid var(--line);border-radius:8px;padding:8px 10px;margin:6px 0;background:#12141a;font-size:12px">' +
            '<b style="color:#eceef2">计划 #' + c.campaign_id + '</b> ' +
            '<span style="color:' + (c.action === 'SCALE_UP' ? '#34d399' : '#fbbf24') + '">' + (c.action === 'SCALE_UP' ? '扩量' : '止损') + '</span> ' +
            '¥' + Number(c.from).toFixed(2) + ' → ¥' + Number(c.to).toFixed(2) +
            ' <span style="color:#9aa0ad">ROAS ' + c.roas + ' / 目标 ' + c.target_roas + '</span>' +
            '<div style="color:#64748b;font-size:11px;margin-top:2px">' + esc(c.reason || '') + '</div></div>';
        });
        if (sk.length) {
          html += '<div style="font-size:11.5px;color:#64748b;margin-top:6px">跳过原因（Top5）：' +
            sk.slice(0, 5).map(s => '#' + s.campaign_id + ' ' + esc(s.reason || '')).join('；') + '</div>';
        }
        // 预览只负责"看到"；勾选执行、二次确认、审计回执在目标工作台完成（2026-10-24 ②前台化）
        html += '<div style="margin-top:8px"><a href="/growth-workbench.html#zoneA" style="display:inline-block;padding:5px 12px;font-size:12px;border-radius:8px;border:1px solid rgba(167,139,250,.4);color:#c4b5fd;text-decoration:none">去工作台勾选执行（留审计） →</a></div>';
        out.innerHTML = html;
      } catch (e) {
        out.innerHTML = '<span style="color:#f87171;font-size:12px">预览失败：' + esc(e.message || e) + '</span>';
      } finally { btn.disabled = false; btn.textContent = '重新预览'; }
    };
  }

  var LOADERS = {
    overview: loadOverview, perf: loadPerf, cohort: loadCohort, insights: loadInsights,
    correlation: loadCorrelation, delivery: loadDelivery
  };

  // boot(cards)：只加载本页声明的卡片；60 秒自动刷新也仅限这些卡片
  function boot(cards) {
    (cards || []).forEach(function (c) { if (LOADERS[c]) LOADERS[c](); });
    setInterval(function () {
      if (!(window.Auth && Auth.ready && Auth.ready())) return;
      (cards || []).forEach(function (c) { if (LOADERS[c]) LOADERS[c](); });
    }, 60000);
  }

  window.Growth = {
    boot: boot, loadOverview: loadOverview, loadPerf: loadPerf, loadCohort: loadCohort,
    loadInsights: loadInsights, loadCorrelation: loadCorrelation, loadDelivery: loadDelivery,
    renderDimChips: renderDimChips, toggleDim: toggleDim, exportCsv: exportCsv, esc: esc
  };
  // 兼容页内 inline onclick（onclick="loadCohort()" 等直接找全局函数）
  ['loadOverview', 'loadPerf', 'loadCohort', 'loadInsights', 'loadCorrelation', 'loadDelivery',
    'renderDimChips', 'toggleDim', 'exportCsv'].forEach(function (n) { window[n] = window.Growth[n]; });
})();
