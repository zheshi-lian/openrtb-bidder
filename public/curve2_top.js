/* curve2_top.js —— 第二曲线实验模块 · 模块内顶栏（唯一导航）
 *
 * 为什么存在（2026-11-03 用户裁定）："这个 tab 跟平台其他页面都没有关系，只能在这个二级目录里
 * 流转……不要跳转到平台首页去。" 因此本模块两页（机会引子 / 实证工作台）都不引平台的
 * console_top / nav / footer，改用本顶栏：品牌不链官网首页、无平台 tab，
 * 导航只在 机会引子 ↔ 实证工作台 之间流转，出模块只能靠浏览器返回。
 *
 * 会话读取与 console_top 同源（applink_admin，localStorage||sessionStorage）；退出走 /api/admin/logout。
 * 自包含：无依赖、自行注入样式（cv2- 前缀，避免与页面类名冲突）。
 */
(function () {
  var CUR = location.pathname;
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function session() {
    try {
      var raw = localStorage.getItem('applink_admin') || sessionStorage.getItem('applink_admin') || '';
      var o = raw ? JSON.parse(raw) : null;
      if (o && o.token) return o;
    } catch (e) {}
    return null;
  }
  var LINKS = [
    { href: '/second-curve.html', label: '机会引子（首页）', match: '/second-curve.html' },
    { href: '/smb-growth.html', label: '实证工作台', match: '/smb-growth.html' }
  ];
  var me = session();
  var right = me
    ? '<span class="cv2-user">' + esc(me.username || '已登录') + '</span>' +
      '<button class="cv2-out" type="button" id="cv2-out">退出</button>'
    : '<a class="cv2-lnk" href="/login.html?next=' + encodeURIComponent(CUR + location.search) + '">登录</a>';
  var nav = LINKS.map(function (l) {
    var on = CUR === l.match;
    return '<a class="cv2-lnk' + (on ? ' on' : '') + '" href="' + l.href + '">' + l.label + '</a>';
  }).join('');
  var h = document.getElementById('cv2top');
  if (!h) { h = document.createElement('div'); h.id = 'cv2top'; document.body.insertBefore(h, document.body.firstChild); }
  h.innerHTML = '<div class="cv2-in">' +
    '<span class="cv2-brand">第二曲线 · SMB 隔离区<i class="cv2-tag">实验模块</i></span>' +
    '<span class="cv2-sp"></span>' + nav +
    '<span class="cv2-sp"></span>' + right + '</div>';
  var ob = document.getElementById('cv2-out');
  if (ob) ob.addEventListener('click', function () {
    try { localStorage.removeItem('applink_admin'); sessionStorage.removeItem('applink_admin'); } catch (e) {}
    ['auth_token', 'auth_role', 'auth_scope', 'auth_user'].forEach(function (k) {
      try { localStorage.removeItem(k); sessionStorage.removeItem(k); } catch (e) {}
    });
    fetch('/api/admin/logout', { method: 'POST' }).catch(function () {});
    location.href = '/login.html';
  });
  var st = document.createElement('style');
  st.textContent =
    '#cv2top{background:#0f1118;border-bottom:1px solid #23262f;font:13px/1.6 Montserrat,-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}' +
    '#cv2top .cv2-in{max-width:1240px;margin:0 auto;padding:9px 16px;display:flex;align-items:center;gap:14px;flex-wrap:wrap}' +
    '#cv2top .cv2-brand{font-weight:800;color:#eceef2;letter-spacing:.3px}' +
    '#cv2top .cv2-tag{font-style:normal;font-size:10px;font-weight:700;color:#f59e0b;border:1px solid rgba(245,158,11,.4);border-radius:5px;padding:1px 6px;margin-left:8px;vertical-align:1px}' +
    '#cv2top .cv2-sp{flex:1}' +
    '#cv2top .cv2-lnk{color:#9aa0ad;text-decoration:none;padding:4px 2px;border-bottom:2px solid transparent}' +
    '#cv2top .cv2-lnk.on{color:#c4b5fd;border-bottom-color:#c4b5fd}' +
    '#cv2top .cv2-lnk:hover{color:#eceef2}' +
    '#cv2top .cv2-user{color:#9aa0ad}' +
    '#cv2top .cv2-out{background:transparent;color:#9aa0ad;border:1px solid #2a2e3a;border-radius:7px;padding:3px 10px;cursor:pointer;font:inherit}' +
    '#cv2top .cv2-out:hover{color:#eceef2;border-color:#8b5cf6}';
  document.head.appendChild(st);
})();
