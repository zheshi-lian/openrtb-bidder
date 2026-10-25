/* conclusion.js —— 「一句话结论」的唯一实现（2026-10-22）
 * ---------------------------------------------------------------
 * 背景：/growth-overview.html（我的概览）与 /analytics.html（今日结论）各内联了一份完全相同的
 *       取数 + 渲染逻辑，源码里只能靠注释互相提醒"改一处必须同步另一处"——这不是单一事实源，
 *       迟早漂移。抽成组件后，逻辑只有这一份。
 *       2026-10-25：analytics.html 撤销独立 tab（与概览结论卡重复）改为跳转页，
 *       本组件当前唯一挂载点是 /growth-overview.html 顶部卡片。
 *
 * 用法：
 *   <div id="landingConclusion" class="concl">加载中…</div>
 *   <div class="hint" id="landingConclusion-note"></div>   <!-- 可选，有则自动填口径说明 -->
 *   <script src="/conclusion.js"></script>
 *   <script>Conclusion.mount('landingConclusion');</script>
 *
 * 口径纪律（不要改）：
 *   · 只取 /api/advertiser/insights 的 conclusion 字段，不加载整张洞察卡（那是 /growth-insights.html 的职责）；
 *   · insufficient（曝光 < 100）时明说"样本不足，暂不下结论"，不编造趋势；
 *   · 开发者 / 管理员身份不假装能看广告主结论，直接指路到各自的页面。
 */
(function () {
  var NOTE = '样本不足（曝光 &lt; 100）时平台只说“还没到能下结论的量”，不编造趋势。' +
    '<a href="/growth-insights.html">查看完整 AI 洞察（KPI 环比 / 异常归因 / 建议动作）→</a>';

  function say(box, t, bad) { box.textContent = t; box.style.color = bad ? '#f87171' : ''; }
  function roleNow() { return (window.Auth && Auth.role ? Auth.role() : '') || ''; }

  function mount(id) {
    var box = document.getElementById(id);
    if (!box) return;
    var note = document.getElementById(id + '-note');
    if (note) note.innerHTML = NOTE;

    function load() {
      var r = roleNow();
      if (!r) { say(box, '请先登录广告主账号后查看结论（当前未登录）。'); return; }
      if (r === 'publisher') { say(box, '这是广告主视角的看板；你的收益数据请到「收益报表」/publisher_report.html。'); return; }
      if (r === 'admin') { say(box, '当前是管理员身份：结论按广告主作用域统计，平台全局请到运营控制台 /console.html。'); return; }
      fetch('/api/advertiser/insights?days=7').then(function (x) { return x.json(); }).then(function (d) {
        if (!d || d.ok === false) { say(box, '结论加载失败：' + ((d && d.error) || '未知错误'), true); return; }
        var t = d.conclusion || d.rule_conclusion || '';
        say(box, d.insufficient ? ('样本不足，暂不下结论：' + t) : t);
      }).catch(function (e) { say(box, '结论加载失败：' + e.message, true); });
    }

    // 与全站一致的登录态守卫：已登录立即跑，未登录等 Auth 就绪再跑（不要写两个独立语句，会打两遍请求）
    if (window.Auth && Auth.ready()) load();
    else if (window.Auth && typeof Auth.onAuth === 'function') Auth.onAuth(load);
    else document.addEventListener('DOMContentLoaded', load);
  }

  window.Conclusion = { mount: mount, NOTE: NOTE };
})();
