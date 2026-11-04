/* subscribe-card.js —— 全产品共享「每日提醒」订阅卡注入器（2026-11-01）
 *
 * 用法：页面 <script src="/subscribe-card.js?v=20261101" data-product="tarot" defer></script>
 * 可选 data-theme="light|dark"（缺省自动探测页面底色，浅色页如作业本用浅卡）。
 * 自动在页脚前插入订阅卡，POST /api/astro/subscribe 带 product 字段
 * （后端 per-product 提醒文案/链接，双确认 + 一键退订）。
 * 星座站 13 页由 app.js 自己注入（带星座维度），勿在同页重复引入本脚本。
 */
(function () {
  var PRODUCT = (document.currentScript && document.currentScript.getAttribute('data-product')) || 'astro';
  var LABEL = {
    astrology: '破局行动卡', tarot: '每日一牌', 'star-cal': '今日星签', 'image-tool': '免费生成额度',
    writing: '写作台', ziwei: '命盘回顾', homework: '作业清单', astro: '运势更新',
  }[PRODUCT] || '每日更新';

  function ready(fn) {
    if (document.readyState !== 'loading') fn();
    else document.addEventListener('DOMContentLoaded', fn);
  }

  ready(function () {
    if (document.getElementById('globalSubCard')) return;
    // 2026-11-05 走查 P0：footer.js 与本脚本同为 DOMContentLoaded 且排在本脚本之后，
    // 旧兜底 `|| document.body` 会把卡片 insertBefore 到 <body> 之前——压住首屏。
    // 兜底改为「无 footer 就挂 body 末尾」，订阅卡永远不进首屏。
    var footer = document.querySelector('.site-footer') || document.querySelector('footer');
    var atEnd = !footer;

    // 主题自适应：data-theme 显式指定优先；否则按 body 底色亮度探测
    var light = false;
    try {
      var attr = document.currentScript ? document.currentScript.getAttribute('data-theme') : null;
      if (attr === 'light') light = true;
      else if (attr !== 'dark') {
        var bg = getComputedStyle(document.body).backgroundColor;
        var m = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
        if (m) light = (0.299 * m[1] + 0.587 * m[2] + 0.114 * m[3]) > 140;
      }
    } catch (e) {}
    var C = light
      ? { boxBg: '#faf6ec', bd: '#d8cfb8', fg: '#4a4230', mut: '#8a8271', inBg: '#fffdf7', inBd: '#d8cfb8', inFg: '#3a3527' }
      : { boxBg: '#12141a', bd: '#2a2e3a', fg: '#c4b5fd', mut: '#9aa0ad', inBg: '#0c0d12', inBd: '#343946', inFg: '#eceef2' };

    var box = document.createElement('section');
    box.id = 'globalSubCard';
    box.style.cssText = 'margin:18px 16px ' + (atEnd ? '22px' : '8px') + ';padding:14px 16px;border:1px solid ' + C.bd +
      ';border-radius:12px;background:' + C.boxBg + ';font-family:inherit';
    var inputStyle = 'flex:1;min-width:210px;padding:10px 12px;border:1px solid ' + C.inBd +
      ';border-radius:8px;background:' + C.inBg + ';color:' + C.inFg + ';font-family:inherit';
    box.innerHTML =
      '<div style="font-size:14px;font-weight:700;color:' + C.fg + ';margin-bottom:6px">📬 每天 1 封提醒，不漏掉今天的' + LABEL + '</div>' +
      '<p style="font-size:12px;color:' + C.mut + ';line-height:1.7;margin:0 0 10px">每天上午一封邮件。需要先点确认邮件才算订阅，随时可在邮件底部一键退订。</p>' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
      '<input id="gscEmail" type="email" placeholder="you@example.com" style="' + inputStyle + '">' +
      '<button id="gscBtn" style="padding:10px 16px;border:0;border-radius:8px;background:#8b5cf6;color:#fff;font-weight:700;cursor:pointer;font-family:inherit">订阅提醒</button></div>' +
      '<div id="gscMsg" style="font-size:12px;color:' + C.mut + ';margin-top:8px;min-height:16px"></div>';
    if (atEnd) document.body.appendChild(box);
    else footer.parentNode.insertBefore(box, footer);

    var btn = document.getElementById('gscBtn');
    if (!btn) return;
    btn.onclick = async function () {
      var em = document.getElementById('gscEmail');
      var msg = document.getElementById('gscMsg');
      var v = em && em.value.trim();
      if (!v || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) { msg.style.color = '#f87171'; msg.textContent = '请填写有效邮箱'; return; }
      btn.disabled = true; msg.style.color = ''; msg.textContent = '提交中…';
      try {
        var r = await fetch('/api/astro/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: v, product: PRODUCT }) });
        var d = await r.json();
        if (d.ok) {
          msg.style.color = '#34d399'; msg.textContent = d.note || '确认邮件已发送，请到邮箱点确认。';
          try { window.alTrack && alTrack('subscribe', { product: PRODUCT }); } catch (e) {}
        } else { msg.style.color = '#f87171'; msg.textContent = d.error || '订阅失败，请稍后再试'; }
      } catch (e) { msg.style.color = '#f87171'; msg.textContent = '网络异常：' + e.message; }
      finally { btn.disabled = false; }
    };
  });
})();
