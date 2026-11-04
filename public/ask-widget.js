/* ask-widget.js —— 匿名访客问答浮窗「Ask AppLink」（2026-11-05）
 * 用法：页面 </body> 前一行：<script src="/ask-widget.js?v=20261105" defer></script>
 * 依赖：POST /api/public/ask（routes_ask.js，接地 llms-full，限流 10/min/IP）。
 * 纪律：回答不编造（prompt 硬约束+验证台实测）；LLM 挂了显示诚实兜底；样式零依赖内联。
 */
(function () {
  if (document.getElementById('askFab')) return;
  var css = '' +
    '#askFab{position:fixed;right:18px;bottom:18px;z-index:9998;padding:10px 16px;border-radius:99px;border:1px solid rgba(167,139,250,.45);background:#151327;color:#ddd6fe;font:700 13px/1 Montserrat,"PingFang SC",sans-serif;cursor:pointer;box-shadow:0 10px 26px -12px rgba(0,0,0,.7)}' +
    '#askFab:hover{border-color:#8b5cf6;color:#fff}' +
    '#askPanel{position:fixed;right:18px;bottom:64px;z-index:9999;width:min(360px,calc(100vw - 36px));max-height:min(420px,70vh);display:none;flex-direction:column;border-radius:14px;border:1px solid rgba(255,255,255,.14);background:#12141c;box-shadow:0 24px 60px -24px rgba(0,0,0,.85);overflow:hidden}' +
    '#askPanel.on{display:flex}' +
    '#askLog{flex:1;overflow-y:auto;padding:14px;font:400 13.5px/1.75 Montserrat,"PingFang SC",sans-serif;color:#eceef2}' +
    '#askLog .a{white-space:pre-wrap}' +
    '#askLog .a a{color:#a78bfa}' +
    '#askLog .m{color:#6b7280;font-size:12px}' +
    '#askForm{display:flex;gap:8px;padding:10px;border-top:1px solid rgba(255,255,255,.09)}' +
    '#askInput{flex:1;padding:9px 12px;border-radius:9px;border:1px solid rgba(255,255,255,.14);background:#0c0d12;color:#eceef2;font:400 13px/1.4 inherit}' +
    '#askGo{padding:9px 14px;border-radius:9px;border:0;background:#8b5cf6;color:#fff;font-weight:700;cursor:pointer}' +
    '#askGo:disabled{opacity:.55;cursor:wait}' +
    '#askHead{padding:10px 14px;border-bottom:1px solid rgba(255,255,255,.09);font:700 13px/1 inherit;color:#ddd6fe;display:flex;justify-content:space-between;align-items:center}' +
    '#askClose{cursor:pointer;color:#6b7280;font-size:15px;padding:0 4px}';
  var st = document.createElement('style');
  st.textContent = css;
  document.head.appendChild(st);

  var fab = document.createElement('button');
  fab.id = 'askFab';
  fab.textContent = '💬 问 AppLink';
  var panel = document.createElement('div');
  panel.id = 'askPanel';
  panel.innerHTML =
    '<div id="askHead"><span>Ask AppLink · 只答本站相关问题</span><span id="askClose" title="收起">✕</span></div>' +
    '<div id="askLog"><div class="m">我是官网问答助手，只依据本站资料回答，不编造。随便问：定价 / 分成 / 怎么接入 / 免费工具有哪些…</div></div>' +
    '<form id="askForm"><input id="askInput" maxlength="200" placeholder="想问什么？" autocomplete="off"><button id="askGo" type="submit">问</button></form>';
  document.body.appendChild(fab);
  document.body.appendChild(panel);

  var log = panel.querySelector('#askLog');
  var input = panel.querySelector('#askInput');
  var go = panel.querySelector('#askGo');
  function open() { panel.classList.add('on'); setTimeout(function () { input.focus(); }, 60); }
  fab.onclick = function () { panel.classList.toggle('on'); if (panel.classList.contains('on')) open(); };
  panel.querySelector('#askClose').onclick = function () { panel.classList.remove('on'); };

  function addMsg(text, cls) {
    var d = document.createElement('div');
    d.className = cls || 'a';
    d.innerHTML = text;
    log.appendChild(d);
    log.scrollTop = log.scrollHeight;
    return d;
  }
  function linkify(t) {
    return t
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/(\/[a-z0-9-]+(?:\.html|\/)?(?:#[a-z-]+)?)/gi, '<a href="$1">$1</a>');
  }

  panel.querySelector('#askForm').onsubmit = async function (e) {
    e.preventDefault();
    var q = input.value.trim();
    if (!q || go.disabled) return;
    input.value = '';
    addMsg('<b style="color:#c4b5fd">你：</b>' + q.replace(/</g, '&lt;'));
    var slot = addMsg('<span class="m">正在查资料…</span>');
    go.disabled = true;
    try {
      var r = await fetch('/api/public/ask', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ q: q }) });
      var d = await r.json();
      if (d.ok) {
        slot.innerHTML = linkify(d.text) + (d.cached ? ' <span class="m">(缓存)</span>' : '');
      } else {
        slot.innerHTML = '<span style="color:#f87171">' + (d.error || '服务开小差了') + '</span>';
      }
    } catch (err) {
      slot.innerHTML = '<span style="color:#f87171">网络异常，稍后再试</span>';
    } finally {
      go.disabled = false;
      log.scrollTop = log.scrollHeight;
    }
  };
})();
