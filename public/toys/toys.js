/* PlayPicks 玩具内容站接线（对齐 astrology.html 引擎驱动模式）
   数据引擎：页面只报 data-slot，单元由 /api/publisher/boot 下发——
   ?unit_name=玩具 让 boot 按名称提示选位（dellai.xyz 站群同域名多产品，
   不带提示会把最新创建的别家单元发过来）；拿到单元名后再做一次
   「名称含玩具」兜底校验，双保险防串位。 */
(function () {
  var slots = [].slice.call(document.querySelectorAll('.pp-slot'));
  if (!slots.length) return;
  fetch('/api/publisher/boot?domain=' + encodeURIComponent(location.hostname) + '&unit_name=' + encodeURIComponent('玩具'))
    .then(function (r) { return r.json(); })
    .then(function (d) {
      if (!d || !d.ok) return;
      var wait = setInterval(function () {
        if (!(window.平台 && 平台.configure && 平台.defineSlot)) return;
        clearInterval(wait);
        try { 平台.configure({ apiKey: d.publishable_key || '' }); } catch (e) {}
        var ids = [];
        slots.forEach(function (el) {
          if (el.getAttribute('data-defined')) return;
          var u = (d.by_format || {})[el.getAttribute('data-slot')];
          // 兜底校验：boot 无命中时按「最新创建」回落别家产品位 → 不绑，整块隐藏
          if (!u || !u.ad_unit_id || String(u.name || '').indexOf('玩具') < 0) {
            var box = el.closest('.pp-ad'); if (box) box.style.display = 'none';
            return;
          }
          el.setAttribute('data-defined', '1');
          try {
            var s = 平台.defineSlot(el, {
              format: u.format, adUnit: u.ad_unit_id,
              cat: el.getAttribute('data-cat') || 'toys',
              geo: el.getAttribute('data-geo') || 'US',
              floor: Number(u.floor_cny) || 0,
              placement: 'toys_' + el.getAttribute('data-slot')
            });
            if (s && s.id) ids.push(s.id);
          } catch (e) {}
        });
        if (ids.length && 平台.refresh) 平台.refresh(ids);
        // 无填充优雅降级：5s 后仍空的位整块隐藏（自营计划未上时页面不露破版）
        setTimeout(function () {
          slots.forEach(function (el) {
            var box = el.closest('.pp-ad');
            if (box && box.style.display !== 'none' && !el.firstChild) box.style.display = 'none';
          });
        }, 5000);
      }, 300);
      setTimeout(function () { clearInterval(wait); }, 60000);
    }).catch(function () {});

  var y = document.getElementById('ppYear');
  if (y) y.textContent = new Date().getFullYear();
})();
