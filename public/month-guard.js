/* month-guard.js — 月度运势的「确认过期才隐藏」（2026-12-04）
 *
 * 背景：/tool/astro/* 的「本月运势」是 seo_monthly.js 写进页面的静态正文，
 *   标题里带着年月（如「2026年12月白羊座运势（本月）」）。服务端有定时刷新（monthly_refresh.js），
 *   但只要刷新没成功，页面就会长期挂着上个月的运势——比没有内容更糟。
 *
 * 兜底原则（2026-12-04 修订）：**只在明确读到「非当月」时才隐藏。**
 *   上一版把 data-ym 缺失也当成过期，结果在旧内容（无 data-ym）上把 12 页的月度块整块藏掉了，
 *   内容凭空消失比显示过期更难被发现。所以现在：
 *     · data-ym 合法且 != 当月  → 隐藏（data-stale 记原值，便于排查）
 *     · data-ym 缺失 / 格式不对 → 不隐藏，console.warn 一条（每页仅一条）
 *     · data-ym == 当月         → 确保可见
 *   代价：万一生成器漏写 data-ym，过期内容会露出来。这个风险由服务端 status 接口兜住
 *   （/api/seo/monthly-status 的 ok:false），而不是靠让用户看不到内容来解决。
 *
 * 用法：页面 </body> 前加 <script src="/month-guard.js?v=3" defer></script>
 */
(function () {
  'use strict';
  var YM_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
  var warned = false;
  var reported = false;   // 每页只报一次，避免重复调用把同一访问算成多次

  function ymNow() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
  }
  function warnMissing(raw) {
    if (warned) return;
    warned = true;
    if (typeof console !== 'undefined' && console.warn) {
      console.warn('[month-guard] #month-static 的 data-ym 缺失或格式非法（' + JSON.stringify(raw || '') +
        '），按可见处理、不隐藏；请重跑 seo_monthly.js 补齐属性。');
    }
  }

  // 真隐藏了月度块 = 有真实流量撞上了过期内容，这必须可计数（否则只会收到「最近内容变少了」的抱怨）。
  // 复用页面已有的埋点：track.js 暴露的 window.alTrack(event, props)，它自带 sid/path/去重 eid 与失败补发。
  // 本来就没加载 track.js（脚本被拦/老页面）时不编造请求，只告警，绝不静默。
  function reportStale(blockYm, nowYm) {
    if (reported) return;
    reported = true;
    var props = { block_ym: blockYm, now_ym: nowYm, page: location.pathname };
    function send() {
      if (typeof window.alTrack === 'function') {
        try { window.alTrack('month_stale_hidden', props); } catch (e) {}
        return true;
      }
      return false;
    }
    if (send()) return;
    // defer 顺序里 track.js 在前，正常已就绪；兜底等一次 load（track.js 慢/被延迟时）。
    window.addEventListener('load', function () {
      if (!send() && typeof console !== 'undefined' && console.warn) {
        console.warn('[month-guard] 月度块已隐藏（' + blockYm + '≠' + nowYm + '），但 window.alTrack 不可用，未上报 month_stale_hidden');
      }
    }, { once: true });
  }

  function check() {
    var el = document.getElementById('month-static');
    if (!el) return null;
    var raw = el.getAttribute('data-ym');
    var ym = YM_RE.test(String(raw || '')) ? String(raw) : '';
    var now = ymNow();

    if (!ym) {
      // 读不到月份 = 无法判定过期 → 不隐藏（fail-open），只告警。
      el.removeAttribute('hidden');
      el.setAttribute('data-month-guard', 'missing-ym');
      warnMissing(raw);
      return { ym: '', now: now, stale: false, action: 'visible-missing-ym' };
    }

    var stale = ym !== now;
    if (stale) {
      el.setAttribute('hidden', '');
      el.setAttribute('data-stale', ym);
      el.setAttribute('data-month-guard', 'hidden-stale');
      reportStale(ym, now);
    } else {
      el.removeAttribute('hidden');
      el.removeAttribute('data-stale');
      el.setAttribute('data-month-guard', 'visible');
    }
    return { ym: ym, now: now, stale: stale, action: stale ? 'hidden-stale' : 'visible' };
  }

  window.__monthGuard = check;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', check);
  else check();
})();
