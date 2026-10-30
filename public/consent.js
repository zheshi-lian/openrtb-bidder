// Cookie / 本地存储告知条（自包含，无外部依赖）
// ------------------------------------------------------------------
// 为什么不是"广告 Cookie 同意开关"：平台没有投放任何广告用途的 Cookie，
// 只有一个必要的后台会话 Cookie（adm）与登录令牌（localStorage）。
// 做一个假开关只会误导用户，所以这里如实告知使用项 + 给出隐私政策入口，
// 并记录"已告知"状态（localStorage），不再重复打扰。
(function () {
  var KEY = 'applink_consent_v1';
  if (window.location.pathname === '/login.html') return;
  try { if (localStorage.getItem(KEY)) return; } catch (e) { return; }
  document.addEventListener('DOMContentLoaded', function () {
    try { if (document.getElementById('applink-consent')) return; } catch (e) { return; }
    var box = document.createElement('div');
    box.id = 'applink-consent';
    box.setAttribute('role', 'region');
    box.setAttribute('aria-label', 'Cookie 与本地存储说明');
    box.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:9999;background:#12141a;border-top:1px solid rgba(255,255,255,.12);' +
      'color:#dbe4ff;font:400 13px/1.7 "Montserrat",-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;' +
      'box-shadow:0 -8px 30px rgba(0,0,0,.45);padding:12px 18px;display:flex;gap:14px;align-items:center;flex-wrap:wrap';
    var text = document.createElement('div');
    text.style.cssText = 'flex:1 1 420px;min-width:260px';
    text.innerHTML = '本站在服务必需范围内使用一个会话 Cookie（<code style="background:rgba(255,255,255,.08);padding:1px 5px;border-radius:4px">adm</code>，' +
      '仅后台登录态）与浏览器本地存储保存登录令牌；<b>不设置广告追踪 Cookie，不做跨站画像</b>。详见<a href="/privacy.html" style="color:#a78bfa">隐私政策</a>。';
    var btn = document.createElement('button');
    btn.textContent = '知道了';
    btn.style.cssText = 'flex:none;background:#8b5cf6;color:#fff;border:0;border-radius:8px;padding:8px 16px;font-size:13px;font-weight:700;cursor:pointer';
    var savedPad = '';
    btn.onclick = function () {
      try { localStorage.setItem(KEY, new Date().toISOString()); } catch (e) {}
      if (box.parentNode) box.parentNode.removeChild(box);
      document.body.style.paddingBottom = savedPad;
    };
    box.appendChild(text);
    box.appendChild(btn);
    document.body.appendChild(box);
    // 固定条会盖住文档末尾的主 CTA（注册页「完成注册」正好在那里，公域首访用户点不到），
    // 这里给 body 补同高的下内边距；用户点「知道了」后还原。
    savedPad = document.body.style.paddingBottom;
    var fit = function () { document.body.style.paddingBottom = (box.offsetHeight + 10) + 'px'; };
    fit();
    try { new ResizeObserver(fit).observe(box); } catch (e) {}
  });
})();
