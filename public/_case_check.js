
// ===== 案例：拉 GET /api/public/case-study 实时渲染 =====
// 为什么不用静态文案：静态会腐化（改了功能没人同步改文案），而这里的数据与后台报表同源，
// 谁都能自己跑一遍 scripts/case_study_data.js 核对。接口失败时整段降级为提示，不留下空卡片。
(function () {
  var ov = document.getElementById('caseOv'), list = document.getElementById('caseList'),
      sec = document.getElementById('cases');
  if (!ov || !list) return;
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
    return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]; }); }
  function dl(items) {
    return '<dl>' + (items || []).map(function (f) {
      return '<dt>' + esc(f.label) + '</dt><dd>' + esc(f.value) + (f.unit ? ' ' + esc(f.unit) : '') + '</dd>';
    }).join('') + '</dl>';
  }
  fetch('/api/public/case-study?limit=3').then(function (r) { return r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status)); })
    .then(function (j) {
      if (!j || !j.ok) throw new Error((j && j.error) || 'no data');
      // 口径先于数字：接口返回了 caliber.label/notes 却一直没渲染 → 访客只看到金额、看不到
      // "这是演示环境记账口径"。任何引用这些数字的人，第一眼必须看到性质说明。
      var cb = document.getElementById('caseCaliber');
      if (cb) {
        var cal = j.caliber || {}, notes = cal.notes || [];
        cb.innerHTML = (cal.label ? '<span class="pill cal">' + esc(cal.label) + '</span> ' : '')
          + (notes.length
            ? '<details><summary>口径说明（' + notes.length + ' 条 · 引用这些数字前请先读）</summary><ul>'
              + notes.map(function (n) { return '<li>' + esc(n) + '</li>'; }).join('') + '</ul></details>'
            : '');
      }
      var o = j.overview || {};
      ov.innerHTML = [
        '<span>竞价胜出 <b>' + esc(o.wins) + '</b> 次</span>',
        '<span>成交金额 <b>¥' + esc(o.gmv_cny) + '</b></span>',
        '<span>在用媒体 <b>' + esc(o.publishers) + '</b> 家</span>',
        '<span>参拍计划 <b>' + esc(o.campaigns_running) + '</b> 个</span>',
        '<span>使用形态 <b>' + esc(o.formats_used) + '</b> 种</span>',
        '<span>AI 交互特征 <b>' + esc(o.ai_feature_rows) + '</b> 条</span>',
      ].join('');
      var cases = (j.cases || []).filter(function (c) { return !c.error; });
      if (!cases.length) { list.innerHTML = '<div class="case"><div class="scen">当前无可展示的案例数据。</div></div>'; return; }
      list.innerHTML = cases.map(function (c) {
        var supply = dl(c.supply), market = dl(c.market), demand = c.demand && c.demand.length ? '<div class="grp">需求侧</div>' + dl(c.demand) : '';
        return '<div class="case reveal">' +
          '<h3>' + esc(c.name) + '</h3>' +
          '<div class="dom">' + esc(c.domain) + ' · ' + esc(c.vertical) + ' · ' + esc(c.role) + '</div>' +
          '<div class="scen">' + esc(c.scenario) + '</div>' +
          '<div class="grp">供给侧</div>' + supply +
          '<div class="grp">市场结构</div>' + market + demand +
          '<div class="repro">复现：' + (c.verify || []).map(esc).join(' ｜ ') + '</div>' +
          '</div>';
      }).join('');
      // 补 reveal 进场：本段是异步渲染的，页面初始化时的 observer 早就跑完了
      if (window.IntersectionObserver) {
        var io = new IntersectionObserver(function (es) {
          es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } });
        }, { threshold: .12 });
        Array.prototype.forEach.call(list.querySelectorAll('.reveal'), function (el) { io.observe(el); });
      } else {
        Array.prototype.forEach.call(list.querySelectorAll('.reveal'), function (el) { el.classList.add('in'); });
      }
    })
    .catch(function (e) {
      if (sec) sec.querySelector('.h2sub').innerHTML =
        '案例数据暂时无法读取（' + esc(e.message) + '）。你可以直接跑 <code>node scripts/case_study_data.js</code>，'
        + '或到 <a href="/demo-console.html" style="color:var(--acc2)">演示控制台</a> 一键实跑，结果是一样的。';
      list.innerHTML = '';
      ov.innerHTML = '';
      var cb2 = document.getElementById('caseCaliber'); if (cb2) cb2.innerHTML = '';
    });
})();

