/* copilot-widget.js —— 增长 Copilot 抽屉（五刀·⑤ / M3 · 2026-10-25）
 * 挂载：growth-insights / campaigns / growth-workbench 三页（广告主高频工作面）。
 * 纪律（与 copilot.js / insights/apply 一致）：
 *   ① 入口按 /api/copilot/status 的灰度判定显示（后端同样拦截，前端隐藏只是不打扰）；
 *   ② Copilot 只读回答 + 生成提案；提案的"预览执行→确认执行"走
 *      POST /api/advertiser/insights/apply（默认 dry_run、执行留审计 insight_apply_log），
 *      本组件自身不直接改任何投放配置；
 *   ③ 回答里的数字来自服务端快照（insights/tune/pool 同源），UI 原样展示不加工。
 * 自包含：无外部依赖（Auth 可用则带 Bearer，cookie 会话兜底）。 */
(function () {
  'use strict';
  if (window.__copilotWidgetLoaded) return; window.__copilotWidgetLoaded = true;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function api(path, body, method) {
    method = method || (body ? 'POST' : 'GET');
    var t = (window.Auth && Auth.get && Auth.get()) || {};
    return fetch(path, {
      method: method,
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + (t.token || '') },
      body: body ? JSON.stringify(body) : undefined,
    }).then(function (r) { return r.json().catch(function () { return { error: 'bad json' }; }); });
  }

  var st = null;      // /api/copilot/status 结果
  var busy = false;
  var OPEN_KEY = 'copilot_open';

  function injectStyle() {
    var css = document.createElement('style');
    css.textContent = [
      '.cpw-fab{position:fixed;right:22px;bottom:22px;z-index:9000;width:52px;height:52px;border-radius:50%;',
      '  border:1px solid rgba(167,139,250,.45);background:linear-gradient(135deg,#12141a,#1e2129);color:#a78bfa;',
      '  font-size:22px;cursor:pointer;box-shadow:0 6px 22px rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center}',
      '.cpw-fab:hover{border-color:#a78bfa}',
      '.cpw-panel{position:fixed;right:22px;bottom:86px;z-index:9001;width:min(400px,calc(100vw - 44px));height:min(560px,calc(100vh - 130px));',
      '  display:none;flex-direction:column;border:1px solid rgba(167,139,250,.35);border-radius:14px;overflow:hidden;',
      '  background:#0a0f1f;box-shadow:0 14px 44px rgba(0,0,0,.55)}',
      '.cpw-panel.cpw-open{display:flex}',
      '.cpw-head{display:flex;align-items:center;gap:8px;padding:10px 14px;border-bottom:1px solid rgba(167,139,250,.2);background:#0c1428}',
      '.cpw-head b{font-size:13.5px;color:#c8ccd6}',
      '.cpw-head .cpw-sub{font-size:11px;color:#64748b}',
      '.cpw-x{margin-left:auto;background:none;border:none;color:#64748b;font-size:16px;cursor:pointer;line-height:1}',
      '.cpw-x:hover{color:#c8ccd6}',
      '.cpw-log{flex:1;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:10px}',
      '.cpw-msg{max-width:88%;padding:9px 12px;border-radius:10px;font-size:12.5px;line-height:1.75;white-space:pre-wrap;word-break:break-word}',
      '.cpw-q{align-self:flex-end;background:#1e2129;border:1px solid rgba(167,139,250,.3);color:#c8ccd6}',
      '.cpw-a{align-self:flex-start;background:#12141a;border:1px solid rgba(100,116,139,.3);color:#c8ccd6}',
      '.cpw-meta{font-size:10.5px;color:#64748b;margin-top:6px}',
      '.cpw-prop{margin-top:8px;border:1px solid rgba(52,211,153,.4);border-radius:8px;padding:8px 10px;background:rgba(52,211,153,.05);font-size:11.5px;line-height:1.6}',
      '.cpw-prop button{padding:4px 10px;font-size:11px;border-radius:7px;border:1px solid rgba(52,211,153,.5);',
      '  color:#34d399;background:transparent;cursor:pointer;margin-top:6px}',
      '.cpw-prop button:disabled{opacity:.45;cursor:not-allowed}',
      '.cpw-chips{display:flex;gap:6px;flex-wrap:wrap;padding:8px 12px 0}',
      '.cpw-chip{font-size:11px;padding:4px 10px;border-radius:12px;border:1px solid rgba(167,139,250,.35);color:#9aa0ad;background:none;cursor:pointer}',
      '.cpw-chip:hover{color:#a78bfa;border-color:#a78bfa}',
      '.cpw-input{display:flex;gap:8px;padding:10px 12px}',
      '.cpw-input textarea{flex:1;resize:none;height:44px;max-height:88px;padding:9px 10px;border-radius:9px;font-size:12.5px;',
      '  border:1px solid rgba(100,116,139,.4);background:#12141a;color:#c8ccd6;outline:none;font-family:inherit}',
      '.cpw-input textarea:focus{border-color:rgba(167,139,250,.6)}',
      '.cpw-send{padding:0 16px;border-radius:9px;border:1px solid rgba(167,139,250,.5);background:#1e2129;color:#a78bfa;cursor:pointer;font-size:13px}',
      '.cpw-send:disabled{opacity:.45;cursor:not-allowed}',
    ].join('\n');
    document.head.appendChild(css);
  }

  var QUICK = [
    '为什么我的计划没量？',
    '我哪条计划 ROAS 最差？',
    '引擎建议怎么调预算？',
    '给我一条今天最该做的事。',
  ];

  function render(root) {
    injectStyle();
    var fab = document.createElement('button');
    fab.className = 'cpw-fab'; fab.title = '增长 Copilot'; fab.textContent = '💬';
    var panel = document.createElement('div');
    panel.className = 'cpw-panel';
    panel.innerHTML =
      '<div class="cpw-head"><b>增长 Copilot</b>'
      + '<span class="cpw-sub">只读回答 · 提案需本人确认执行</span>'
      + '<button class="cpw-x" title="收起">✕</button></div>'
      + '<div class="cpw-log" id="cpwLog"></div>'
      + '<div class="cpw-chips" id="cpwChips"></div>'
      + '<div class="cpw-input">'
      + '<textarea id="cpwText" maxlength="500" placeholder="问投放现状：哪条计划 ROAS 最差 / 预算怎么调 / 池子多大…"></textarea>'
      + '<button class="cpw-send" id="cpwSend">发送</button></div>';
    document.body.appendChild(fab); document.body.appendChild(panel);

    var log = panel.querySelector('#cpwLog'), text = panel.querySelector('#cpwText'),
        send = panel.querySelector('#cpwSend'), chips = panel.querySelector('#cpwChips');
    QUICK.forEach(function (q) {
      var b = document.createElement('button'); b.className = 'cpw-chip'; b.textContent = q;
      b.onclick = function () { text.value = q; doSend(); };
      chips.appendChild(b);
    });

    function open(v) {
      panel.classList.toggle('cpw-open', v);
      try { localStorage.setItem(OPEN_KEY, v ? '1' : '0'); } catch (e) {}
      if (v && !log.children.length) greet();
      if (v) text.focus();
    }
    fab.onclick = function () { open(!panel.classList.contains('cpw-open')); };
    panel.querySelector('.cpw-x').onclick = function () { open(false); };

    // 深链入口：任意页面/卡片可以 (a) 调 window.CopilotDrawer.open(question)，或
    // (b) 跳转带 ?copilot=<问题> 的链接（晨报卡/诊断条目用这个）。
    // 预设问题自动发送，等价于用户手动输入——回答纪律与手问完全一致。
    window.CopilotDrawer = {
      open: function (question) {
        open(true);
        if (question && !busy) { text.value = String(question).slice(0, 500); doSend(); }
      },
    };
    var preset = '';
    try {
      var u = new URL(location.href);
      preset = (u.searchParams.get('copilot') || u.hash.replace(/^#copilot=/, '') || '').trim();
    } catch (e) {}
    if (preset) { open(true); text.value = preset.slice(0, 500); doSend(); }

    function bubble(cls, html) {
      var d = document.createElement('div'); d.className = 'cpw-msg ' + cls; d.innerHTML = html;
      log.appendChild(d); log.scrollTop = log.scrollHeight; return d;
    }
    function greet() {
      var d = bubble('cpw-a',
        '你好，我是增长 Copilot。我基于你账户的真实投放数据回答（近 7 天 KPI、预算调优预览、再营销池），'
        + '<b style="color:#a78bfa">不编数字</b>——没数的地方会直说"无数据"。'
        + (st && st.enabled ? '' : '<br>当前 AI 未配置，回答将以系统直出的数据摘要代替。')
        + '<br><span class="cpw-meta">我可以生成调整提案，执行仍需你逐条「预览 → 确认」，全程留审计。</span>');
    }

    /* 提案执行：复用 insights/apply 白名单链路（dry_run 预览 → 二次确认 → 审计回执） */
    function propCard(p) {
      var needCid = (p.action === 'auto_bid_enable' || p.action === 'auto_bid_disable');
      var box = document.createElement('div'); box.className = 'cpw-prop';
      var label = { budget_tune: '预算调优（ROAS 达标扩量 / 不达标止损）',
        auto_bid_enable: '开启自动出价', auto_bid_disable: '关闭自动出价' }[p.action] || p.action;
      box.innerHTML = '<b style="color:#34d399">⚡ 提案 · ' + esc(label) + '</b>'
        + (p.campaign_id ? '（计划 #' + esc(p.campaign_id) + '）' : '')
        + '<br>依据：' + esc(p.reason || 'Copilot 依据快照数字给出')
        + '<br><button>预览执行（dry_run）</button><span class="cpw-out" style="display:block;margin-top:6px"></span>';
      var btn = box.querySelector('button'), out = box.querySelector('.cpw-out');
      if (needCid && !Number(p.campaign_id)) {
        btn.disabled = true; btn.textContent = '需指定计划号（Copilot 未定位到具体计划）';
        return box;
      }
      btn.onclick = async function () {
        if (btn.dataset.confirm === '1') {
          btn.disabled = true; btn.textContent = '执行中…';
          var r2 = await api('/api/advertiser/insights/apply',
            { action: p.action, campaign_id: Number(p.campaign_id) || undefined,
              dry_run: false, confirm: true });
          btn.dataset.confirm = ''; btn.textContent = '预览执行（dry_run）'; btn.disabled = false;
          out.innerHTML = (r2.error)
            ? '<span style="color:#f87171">执行失败：' + esc(r2.error) + '</span>'
            : '<span style="color:#34d399">✓ 已执行，审计 #' + esc(r2.audit_id) + '（回执见 <a href="/growth-workbench.html#zoneC" style="color:#a78bfa">目标工作台 C 区</a>）</span>';
          return;
        }
        btn.disabled = true; btn.textContent = '预览中…';
        var body = { action: p.action, dry_run: true };
        if (Number(p.campaign_id)) body.campaign_id = Number(p.campaign_id);
        var r = await api('/api/advertiser/insights/apply', body);
        btn.disabled = false; btn.textContent = '预览执行（dry_run）';
        if (r.error) { out.innerHTML = '<span style="color:#f87171">' + esc(r.error) + (r.hint ? '——' + esc(r.hint) : '') + '</span>'; return; }
        var res = r.result || {}, lines = [];
        if (res.changes && res.changes.length) {
          res.changes.forEach(function (c) {
            lines.push('计划 #' + c.campaign_id + ' ' + (c.action === 'SCALE_UP' ? '扩量' : '止损')
              + ' ¥' + c.from + ' → ¥' + c.to + '（ROAS ' + c.roas + ' / 目标 ' + c.target_roas + '）');
          });
        } else if (res.prospective) {
          lines.push('计划 #' + res.campaign_id + ' 自动出价 ' + (res.enabled_before ? '开' : '关') + ' → ' + (res.enabled_after ? '开' : '关'));
        } else if (res.changed === 0) {
          lines.push('预览结果：无变化（当前已是目标状态）');
        } else {
          lines.push('预览完成：检查 ' + (res.checked || 0) + ' 条，建议调整 ' + ((res.changes || []).length) + ' 条');
        }
        out.innerHTML = '<b>预览（未做任何修改）：</b><br>' + esc(lines.join('<br>'))
          + '<br><span style="color:#9aa0ad">再点一次按钮执行真实修改（留审计）。</span>';
        btn.dataset.confirm = '1'; btn.textContent = '✓ 确认执行（真改配置）';
      };
      return box;
    }

    function answerCard(r) {
      var wrap = document.createElement('div'); wrap.style.alignSelf = 'flex-start'; wrap.style.maxWidth = '88%';
      var m = bubble('cpw-a', esc(r.answer)
        + '<br><span class="cpw-meta">来源：' + (r.source === 'llm' ? 'AI 基于实时快照回答' : '系统直出数据摘要（AI 不可用）')
        + ' · 数字可在 <a href="/growth-insights.html" style="color:#a78bfa">AI 洞察</a> / <a href="/growth-workbench.html" style="color:#a78bfa">目标工作台</a> 核对</span>');
      wrap.appendChild(m);
      (r.proposals || []).forEach(function (p) { wrap.appendChild(propCard(p)); });
      if ((r.no_data || []).length) {
        var n = document.createElement('div'); n.className = 'cpw-prop';
        n.style.borderColor = 'rgba(251,191,36,.4)'; n.style.background = 'rgba(251,191,36,.05)';
        n.innerHTML = '<b style="color:#fbbf24">无数据（不编造）：</b>' + esc(r.no_data.join('；'));
        wrap.appendChild(n);
      }
      log.appendChild(wrap); log.scrollTop = log.scrollHeight;
    }

    async function doSend() {
      var q = text.value.trim(); if (!q || busy) return;
      text.value = ''; busy = true; send.disabled = true;
      bubble('cpw-q', esc(q));
      var wait = bubble('cpw-a', '<span style="color:#64748b">正在拉取实时数据并思考…</span>');
      try {
        var r = await api('/api/copilot/chat', { message: q });
        wait.remove();
        if (r.error) {
          bubble('cpw-a', '<span style="color:#f87171">' + esc(r.error) + '</span>' + (r.hint ? '<br><span class="cpw-meta">' + esc(r.hint) + '</span>' : ''));
        } else { answerCard(r); }
      } catch (e) {
        wait.remove();
        bubble('cpw-a', '<span style="color:#f87171">网络错误，请稍后重试。</span>');
      }
      busy = false; send.disabled = false; text.focus();
    }
    send.onclick = doSend;
    text.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); doSend(); }
    });

    var reOpen = false;
    try { reOpen = localStorage.getItem(OPEN_KEY) === '1'; } catch (e) {}
    if (reOpen) open(true);
  }

  function boot() {
    api('/api/copilot/status').then(function (d) {
      if (!d || d.error || !d.gray) return;   // 未登录 / 灰度外 / 出错：不渲染入口
      st = d;
      render();
    }).catch(function () {});
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
