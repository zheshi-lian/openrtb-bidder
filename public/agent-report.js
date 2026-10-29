/* agent-report.js —— W0 · Agent 晨报的唯一渲染实现（2026-10-25，conclusion.js 同款纪律）
 * ---------------------------------------------------------------
 * 背景：晨报卡原先只内联在 /advertiser-dashboard.html（增长优化域第 2 个三级 tab）。
 *       广告主登录落地页是「我的概览」（growth-overview，第一个 tab）——想看到"今天该做什么"
 *       必须再点一级导航，Agent 能力因此被埋没（2026-10-25 用户走查反馈）。
 *       抽成组件后：/growth-overview.html（主挂载点，登录第一屏）与 /advertiser-dashboard.html
 *       的渲染逻辑只有这一份，不会两处各改各的。
 *
 * 用法：
 *   <div id="agentReport" class="hint">加载中…</div>
 *   <script src="/agent-report.js"></script>
 *   <script>AgentReport.mount('agentReport');</script>
 *
 * 口径纪律（不要改）：
 *   · 只读：晨报本身不写任何配置；条目的"问 Copilot"走 CopilotDrawer/?copilot= 深链，
 *     写操作仍统一走 insights/apply 的预览→确认→审计；
 *   · 每个条目带证据链接（服务端 SQL 可溯源），无数据直说，不编造；
 *   · 挂载点负责外壳（panel/标题），本组件只填内容。
 */
(function () {
  'use strict';
  var AG_SEV = { alert: ['#f87171', '处理'], warn: ['#fbbf24', '提醒'], info: ['#9aa0ad', '了解'] };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function api(path) {
    var t = (window.Auth && Auth.get && Auth.get()) || {};
    return fetch(path, { headers: { 'Authorization': 'Bearer ' + (t.token || '') } })
      .then(function (r) { return r.json().catch(function () { return { error: 'bad json' }; }); });
  }

  function mount(id) {
    var box = document.getElementById(id);
    if (!box) return;
    function roleNow() { return (window.Auth && Auth.role ? Auth.role() : '') || ''; }

    function load() {
      var r = roleNow();
      if (!r) { box.textContent = '请先登录广告主账号后查看晨报（当前未登录）。'; return; }
      if (r === 'publisher') { box.textContent = '这是广告主视角的晨报；你的收益数据请到「收益报表」。'; return; }
      if (r === 'admin') { box.textContent = '当前是管理员身份：晨报按广告主作用域生成；运营日报在控制台 /console.html。'; return; }
      api('/api/agent/morning-report').then(function (d) {
        if (!d || d.error) { box.innerHTML = '<span style="color:#9aa0ad">' + esc((d && d.error) || '晨报生成失败') + '</span>'; return; }
        var hc = d.health === 'alert' ? '#f87171' : d.health === 'warn' ? '#fbbf24' : '#34d399';
        var h = '<div style="display:flex;gap:10px;align-items:baseline;flex-wrap:wrap">'
          + '<span style="color:' + hc + ';font-weight:700">● ' + (d.health === 'alert' ? '需要处理' : d.health === 'warn' ? '有提醒' : '正常') + '</span>'
          + '<span style="font-size:13.5px;color:#eceef2">' + esc(d.summary) + '</span></div>';
        if (d.kpis_7d) {
          h += '<div class="hint" style="margin-top:4px">近 7 天：曝光 ' + Number(d.kpis_7d.impressions).toLocaleString()
            + ' · 消耗 ¥' + d.kpis_7d.spend_cny + ' · 转化 ' + Number(d.kpis_7d.conversions).toLocaleString()
            + (d.audit_id ? ' · 审计 #' + d.audit_id : '') + '</div>';
        }
        if (!d.items.length) {
          h += '<div class="hint" style="padding:6px 0 0">今天没有需要处理的事项。想放量：去 <a href="/growth-workbench.html" style="color:#a78bfa">目标工作台</a> 看预算调优预览，或直接问右下角 Copilot。</div>';
        } else {
          d.items.forEach(function (it) {
            var sv = AG_SEV[it.sev] || AG_SEV.info;
            h += '<div style="display:flex;gap:10px;align-items:flex-start;padding:9px 0;border-top:1px solid #23262f;margin-top:9px">'
              + '<span style="flex:0 0 auto;font-size:11px;font-weight:700;color:' + sv[0] + ';border:1px solid ' + sv[0] + '55;border-radius:5px;padding:1px 7px;margin-top:1px">' + sv[1] + '</span>'
              + '<div style="flex:1"><div style="font-size:13px;color:#eceef2">' + esc(it.title) + '</div>'
              + (it.detail ? '<div class="hint" style="margin-top:2px">' + esc(it.detail) + '</div>' : '')
              + '<div class="hint" style="margin-top:4px">'
              + (it.evidence || []).map(function (e2) { return '<a href="' + e2.href + '" style="color:#a78bfa">' + esc(e2.label) + '</a>'; }).join(' · ');
            if (it.ask) {
              // Copilot 已挂载（本页有 FAB）→ 页内直问；未挂载 → 深链到概览页自动问。同一通道、同一回答纪律。
              h += ' · <a href="/growth-overview.html?copilot=' + encodeURIComponent(it.ask) + '" style="color:#34d399" onclick="' +
                (window.CopilotDrawer ? 'CopilotDrawer.open(' + JSON.stringify(it.ask).replace(/"/g, '&quot;') + ');return false;' : '') + '">问 Copilot →</a>';
            }
            h += '</div></div></div>';
          });
        }
        box.innerHTML = h;
      }).catch(function (e) { box.innerHTML = '<span style="color:#9aa0ad">晨报生成失败：' + esc(e.message) + '</span>'; });
    }

    if (window.Auth && Auth.ready()) load();
    else if (window.Auth && typeof Auth.onAuth === 'function') Auth.onAuth(load);
    else document.addEventListener('DOMContentLoaded', load);
  }

  window.AgentReport = { mount: mount };
})();
