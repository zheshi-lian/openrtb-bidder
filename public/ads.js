/* ads.js —— 站点展示广告加载器（Google AdSense）
 * 读取 /api/ads/config；发布商 ID 与 CMP ID 未同时配置时不加载任何广告脚本。
 * 启用时先加载 Google CMP（Funding Choices），再加载 AdSense 脚本并初始化 <ins class="adsbygoogle"> 广告位。
 * 用法：<script src="/ads.js?v=..." defer></script>
 */
(function () {
  if (window.__dellaiAdsLoaded) return;
  window.__dellaiAdsLoaded = true;

  function loadScript(src, cb) {
    var s = document.createElement('script');
    s.async = true;
    s.src = src;
    s.onload = cb;
    (document.head || document.documentElement).appendChild(s);
  }

  function fillSlots(client) {
    var slots = document.querySelectorAll('ins.adsbygoogle:not([data-adsbygoogle-status])');
    (window.adsbygoogle = window.adsbygoogle || []);
    for (var i = 0; i < slots.length; i++) {
      if (!slots[i].getAttribute('data-ad-client')) slots[i].setAttribute('data-ad-client', client);
      try { window.adsbygoogle.push({}); } catch (e) {}
    }
  }

  fetch('/api/ads/config')
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (cfg) {
      if (!cfg || !cfg.enabled || !cfg.client || !cfg.cmp_script_url) return;
      var start = function () {
        loadScript('https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=' + encodeURIComponent(cfg.client), function () {
          fillSlots(cfg.client);
        });
      };
      loadScript(cfg.cmp_script_url, start);
    })
    .catch(function () {});
})();
