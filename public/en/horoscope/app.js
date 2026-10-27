/* en/horoscope/app.js —— English horoscope front-end (2026-10-27)
 * One page per sign. Tabs: Today / This week / This month. Generate → /api/ai-tool (lang:'en').
 * Cached per sign+period+day (one read per day, like the CN edition). Telemetry: data-app="horoscope".
 */
(function () {
  'use strict';
  var body = document.body;
  var sign = body.getAttribute('data-sign') || '';
  var period = 'daily';
  var loading = false;
  var $ = function (id) { return document.getElementById(id); };
  var out = $('out');
  var PERIOD = { daily: 'Today', weekly: 'This week', monthly: 'This month' };

  function track(ev, props) { try { if (window.alTrack) window.alTrack(ev, props || {}); } catch (e) {} }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function day() { return new Date().toISOString().slice(0, 10); }
  function ckey() { return 'hor_en_' + day() + '_' + sign + '_' + period; }
  function read(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } }
  function write(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }

  function render() {
    if (!out) return;
    if (loading) {
      out.innerHTML = '<section class="panel result"><div class="skeleton"></div><div class="skeleton short"></div><div class="skeleton"></div></section>';
      return;
    }
    var hit = read(ckey());
    var result = hit && hit.text ? hit.text : '';
    if (!result) {
      out.innerHTML = '<section class="panel empty"><p>Tap Generate for your ' + (PERIOD[period] || '').toLowerCase() + ' reading.</p></section>';
      return;
    }
    out.innerHTML = '<section class="panel result">' +
      '<div class="result-head"><div><div class="kicker">' + esc(sign) + ' · ' + (PERIOD[period] || '') + '</div>' +
      '<h2>' + esc(sign) + ' · ' + (PERIOD[period] || '') + '</h2></div><span class="badge">AI</span></div>' +
      '<p class="fortune">' + esc(result) + '</p>' +
      '<div class="actions"><button class="ghost" id="copyBtn">Copy</button>' +
      '<button class="ghost" id="shareBtn">Share</button>' +
      (sign ? '<a class="ghost" href="./' + sign.toLowerCase() + '.html">Sign page</a>' : '') +
      '</div></section>';
    var cb = $('copyBtn');
    if (cb) cb.onclick = function () {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(result).then(function () { cb.textContent = 'Copied ✓'; track('share_success', { method: 'copy' }); });
      }
    };
    var sb = $('shareBtn');
    if (sb) sb.onclick = function () {
      var t = sign + ' · ' + (PERIOD[period] || '') + ' reading: ' + result.slice(0, 120) + '... Read yours 👉 ' + location.origin + '/en/horoscope/';
      track('share_click', { tool: 'horoscope' });
      if (navigator.share) navigator.share({ title: sign + ' horoscope', text: t, url: location.origin + '/en/horoscope/' })
        .then(function () { track('share_success', { method: 'native' }); }, function () {});
      else if (navigator.clipboard && navigator.clipboard.writeText)
        navigator.clipboard.writeText(t).then(function () { sb.textContent = 'Copied ✓'; track('share_success', { method: 'copy' }); });
    };
  }

  function generate() {
    if (loading || !sign) return;
    loading = true;
    render();
    var t0 = Date.now();
    track('generate_start', { sign: sign, period: period });
    fetch('/api/ai-tool', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool: 'astrology', lang: 'en', sign: sign, mode: 'overview', type: period })
    }).then(function (r) { return r.json(); }).then(function (d) {
      var text = d.result || '';
      if (!d.ok || !text) throw new Error(d.message || 'Generation failed');
      write(ckey(), { text: text, ts: Date.now() });
      loading = false;
      render();
      track('generate_success', { sign: sign, period: period, ms: Date.now() - t0, source: d.source || '' });
    }).catch(function () {
      loading = false;
      render();
      track('generate_fail', { sign: sign, period: period });
    });
  }

  document.querySelectorAll('[data-period]').forEach(function (b) {
    b.onclick = function () {
      document.querySelectorAll('[data-period]').forEach(function (x) { x.classList.remove('on'); });
      b.classList.add('on');
      period = b.getAttribute('data-period');
      render();
    };
  });
  var go = $('go');
  if (go) go.onclick = generate;
  render();
  track('page_view', { sign: sign, page: location.pathname });
})();
