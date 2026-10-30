/* AI 工具流式读取（2026-10-30）
 * ---------------------------------------------------------------------------
 * 为什么要有这个文件：/api/ai-tool 整包返回实测 deep 档 33–35s、概览 5–8.6s，
 * 用户全程对着空白等待。服务端带 stream:1 时改走 SSE（text/event-stream），
 * 首 token 约 2s 就到，页面可以边生成边渲染。
 *
 * 用法：
 *   aiToolStream({ tool:'ziwei', mode:'deep', content:'...' }, {
 *     onDelta: function (text) { el.textContent += text; },   // 增量片段
 *     onDone:  function (payload) { ... },                    // 与非流式 JSON 响应同构
 *     onError: function (err) { ... }
 *   });
 *
 * 纪律（改这个文件前先读）：
 *  1) 流式只是加速，绝不能变成新的失败模式。任何一步不成立（浏览器没有
 *     ReadableStream / 服务端没开流式 / 拿到非 SSE 响应）都自动当普通 JSON 处理。
 *  2) 只有「一个 delta 都没收到就断了」才自动回落到一次性请求；已经渲染过内容的
 *     不再重试——重试会把已渲染的正文再追加一遍。
 *  3) 服务端明确的 4xx（参数不对 / 限流）不打回落，直接抛给 onError。
 * ------------------------------------------------------------------------- */
(function () {
  'use strict';

  function parseEvents(buf, onEvent) {
    var i, guard = 0, rest = buf;
    while ((i = rest.indexOf('\n\n')) >= 0 && guard++ < 2000) {
      var raw = rest.slice(0, i).trim();
      rest = rest.slice(i + 2);
      if (raw.indexOf('data:') !== 0) continue;
      var d = raw.slice(5).trim();
      if (!d) continue;
      var j = null;
      try { j = JSON.parse(d); } catch (e) { continue; }
      if (j) onEvent(j);
    }
    return rest;
  }

  function readSse(res, cb, state) {
    var reader = res.body.getReader();
    var dec = new (window.TextDecoder || function () { this.decode = function (v) { return String.fromCharCode.apply(null, v); }; })();
    var buf = '';
    function pump() {
      return reader.read().then(function (x) {
        if (x.done) {
          if (!state.gotDone) {
            var e = new Error('流式中途断开（未收到完成标记）');
            e.streamBroken = true;
            throw e;
          }
          return;
        }
        buf = parseEvents(buf + dec.decode(x.value, { stream: true }), function (j) {
          if (j.type === 'delta') { state.gotDelta = true; if (cb.onDelta) { try { cb.onDelta(j.text || ''); } catch (e) {} } }
          else if (j.type === 'done') { state.gotDone = true; if (cb.onDone) cb.onDone(j); }
        });
        return pump();
      });
    }
    return pump();
  }

  function postJson(body) {
    return fetch('/api/ai-tool', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
  }

  function once(body, cb) {
    return postJson(body).then(function (r) {
      return r.json().then(function (j) { return { ok: r.ok, status: r.status, j: j }; });
    }).then(function (x) {
      if (!x.ok || !x.j || !x.j.ok) {
        var e = new Error((x.j && (x.j.message || x.j.error)) || ('HTTP ' + x.status));
        e.noRetry = true;
        throw e;
      }
      if (cb.onDelta) cb.onDelta(x.j.result || '');
      if (cb.onDone) cb.onDone(x.j);
    });
  }

  function aiToolStream(body, cb) {
    cb = cb || {};
    body = body || {};
    var state = { gotDelta: false, gotDone: false };
    var streamBody = Object.assign({}, body);
    streamBody.stream = 1;
    return postJson(streamBody).then(function (r) {
      if (!r.ok) {
        // 服务端明确拒绝（参数/限流）：读错误体后直接抛，不回落
        return r.json().catch(function () { return {}; }).then(function (j) {
          var e = new Error(j.message || j.error || ('HTTP ' + r.status));
          e.noRetry = true;
          throw e;
        });
      }
      var ct = String(r.headers.get('content-type') || '');
      if (ct.indexOf('text/event-stream') < 0 || !r.body || typeof r.body.getReader !== 'function') {
        return once(body, cb);          // 服务端没走流式 → 当普通 JSON 处理
      }
      return readSse(r, cb, state);
    }).catch(function (e) {
      if (e && e.noRetry) { if (cb.onError) cb.onError(e); throw e; }
      if (state.gotDelta) { if (cb.onError) cb.onError(e); throw e; }
      // 一个字都没渲染就断了 → 退回一次性请求，功能不降级
      return once(body, cb).catch(function (e2) { if (cb.onError) cb.onError(e2); throw e2; });
    });
  }

  window.aiToolStream = aiToolStream;
})();
