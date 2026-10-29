/* tablepager.js —— 全站表格自动分页（零依赖）
 * ---------------------------------------------------------------
 * 用法：页面引入本文件后调用 TablePager.auto()（或引入即自动执行一次 + MutationObserver 跟随异步渲染）。
 * 规则（对齐竞品控制台习惯：长表必须翻页，短表保持原样）：
 *   - 只处理 tbody 行数 > 阈值（默认 15，data-pagesize 可覆盖）的数据表；
 *   - 表格加 data-nopage（或处于 .nopage 容器内）则跳过——文档型/说明型表格用这个豁免；
 *   - 翻页只是隐藏越界行 + 在表格后插入轻量分页条（共 N 行 · 第 x/y 页 · 上一页/下一页 · 每页 15/50/全部）；
 *   - tbody 被 API 重新渲染时（MutationObserver 防抖跟随）自动重算，页码越界回退；
 *   - 深色主题内联样式，不依赖 design.css。
 */
(function () {
  'use strict';
  var DEFAULT_PAGE_SIZE = 10;   // 2026-10-30 统一默认 10 行/页
  var THRESHOLD = 10;  // 行数不超过该值不翻页（与默认页大小一致）
  var CSS = '.tp-bar{display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:8px 10px;margin-top:6px;font-size:12px;color:#9aa0ad;background:#12141a;border:1px solid #262a35;border-radius:8px}' +
    '.tp-bar button{padding:3px 10px;font-size:12px;border:1px solid #343946;background:#15171f;color:#c8ccd6;border-radius:6px;cursor:pointer}' +
    '.tp-bar button:disabled{opacity:.4;cursor:default}' +
    '.tp-bar select{padding:3px 6px;font-size:12px;border:1px solid #343946;background:#12141a;color:#eceef2;border-radius:6px}' +
    '.tp-bar b{color:#c8ccd6}';

  function styleOnce() {
    if (document.getElementById('tp-style')) return;
    var st = document.createElement('style');
    st.id = 'tp-style';
    st.textContent = CSS;
    document.head.appendChild(st);
  }

  function bodyOf(table) {
    var tbs = table.tBodies;
    for (var i = 0; i < tbs.length; i++) if (tbs[i].rows.length) return tbs[i];
    return tbs[0] || null;
  }

  function inNopage(el) {
    while (el && el !== document.body) {
      if (el.getAttribute && (el.getAttribute('data-nopage') != null)) return true;
      if (el.classList && el.classList.contains('nopage')) return true;
      el = el.parentElement;
    }
    return false;
  }

  function makeBar(table, state) {
    var bar = document.createElement('div');
    bar.className = 'tp-bar noprint';
    bar.innerHTML =
      '<span>共 <b class="tp-n"></b> 行</span>' +
      '<span>第 <b class="tp-cur"></b> / <b class="tp-total"></b> 页</span>' +
      '<button type="button" class="tp-prev">上一页</button>' +
      '<button type="button" class="tp-next">下一页</button>' +
      '<span>每页 <select class="tp-size"><option value="10">10</option><option value="20">20</option><option value="50">50</option><option value="0">全部</option></select> 行</span>';
    bar.querySelector('.tp-prev').addEventListener('click', function () { state.page--; render(table, state); });
    bar.querySelector('.tp-next').addEventListener('click', function () { state.page++; render(table, state); });
    bar.querySelector('.tp-size').addEventListener('change', function () {
      state.size = parseInt(this.value, 10) || 0; // 0=全部
      state.page = 1;
      render(table, state);
    });
    return bar;
  }

  function render(table, state) {
    var body = bodyOf(table);
    if (!body) return;
    var rows = Array.prototype.slice.call(body.rows);
    var n = rows.length;
    var size = state.size || state.pageSize;
    if (!size || size < 1) size = n || 1; // 全部
    var totalPages = Math.max(1, Math.ceil(n / size));
    if (state.page > totalPages) state.page = totalPages;
    if (state.page < 1) state.page = 1;
    var start = (state.page - 1) * size, end = start + size;
    rows.forEach(function (r, i) { r.style.display = (i >= start && i < end) ? '' : 'none'; });
    var bar = state.bar;
    if (!bar || !bar.isConnected) {
      bar = makeBar(table, state);
      state.bar = bar;
      table.parentNode.insertBefore(bar, table.nextSibling);
    }
    bar.querySelector('.tp-n').textContent = n;
    bar.querySelector('.tp-cur').textContent = state.page;
    bar.querySelector('.tp-total').textContent = totalPages;
    bar.querySelector('.tp-prev').disabled = state.page <= 1;
    bar.querySelector('.tp-next').disabled = state.page >= totalPages;
    var sel = bar.querySelector('.tp-size');
    if (sel.value !== String(state.size || 0)) sel.value = String(state.size || 0);
    state.visible = state.size === 0 ? n : size;
  }

  var states = new WeakMap();

  function scanTable(table) {
    if (table.getAttribute('data-nopage') != null || inNopage(table)) { unpage(table); return; }
    var body = bodyOf(table);
    if (!body) return;
    var n = body.rows.length;
    var state = states.get(table);
    var pageSize = parseInt(table.getAttribute('data-pagesize'), 10) || DEFAULT_PAGE_SIZE;
    if (n <= THRESHOLD) { unpage(table); return; } // 短表不翻页
    if (!state) {
      state = { page: 1, size: pageSize, pageSize: pageSize, bar: null, sig: '' };
      states.set(table, state);
    } else {
      state.pageSize = pageSize;
    }
    // 数据集变化（行数或首行内容变了）→ 回到第 1 页，避免停在空页
    var sig = n + '|' + (body.rows[0] ? body.rows[0].innerText.slice(0, 60) : '');
    if (sig !== state.sig) { state.page = 1; state.sig = sig; }
    render(table, state);
  }

  function unpage(table) {
    var state = states.get(table);
    if (!state) return;
    var body = bodyOf(table);
    if (body) Array.prototype.forEach.call(body.rows, function (r) { r.style.display = ''; });
    if (state.bar && state.bar.isConnected) state.bar.remove();
    states.delete(table);
  }

  var scheduled = null;
  function scheduleScan() {
    if (scheduled) return;
    scheduled = setTimeout(function () {
      scheduled = null;
      scan();
    }, 300);
  }

  function scan() {
    styleOnce();
    var tables = document.querySelectorAll('table');
    for (var i = 0; i < tables.length; i++) {
      try { scanTable(tables[i]); } catch (e) { /* 单表异常不影响其它表 */ }
    }
  }

  function auto() {
    if (auto._done) return;
    auto._done = true;
    scan();
    new MutationObserver(scheduleScan).observe(document.body, { childList: true, subtree: true });
  }

  window.TablePager = { auto: auto, scan: scan };
  // 引入即生效：DOM ready 后自动开启（异步渲染由 MutationObserver 跟随）
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', auto);
  else auto();
})();
