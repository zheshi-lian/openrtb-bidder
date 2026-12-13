/* curve2_vlm.js —— 第二曲线实验模块 · AI 视觉复核员（工作台增强，自包含）
 *
 * 为什么是独立文件（2026-12-13）：工作台主文件已经 1800 行，且这条能力是可选的——
 * 没配视觉模型时整个卡片不出现。自成一个文件，主文件只需一行 <script>，开关全在后端 status。
 *
 * 这张卡回答的是演示里被问得最多的一句话："你们说 AI 能看懂，哪儿呢？"
 *   一张现场画面 + 一条规则 → 视觉模型实时判定 → 违规才写入事件库 → 台账 / 验收 / 权益包用量跟着变。
 *   判定是真的，后面的账才有意义；判定不是真的（灌出来的事件），后面的账再精确也是沙盘。
 *
 * 纪律（与 routes_curve2_vlm.js 一致）：
 *   · 模型返回的每个字都当不可信输入，进 DOM 前全部转义；
 *   · 原图只在浏览器本地预览，发给服务端的是缩小后的 JPEG，服务端不落库；
 *   · 失败就显示失败。没有"兜底的假结果"——宁可卡片上写着不可用，也不编一条判定；
 *   · 403 在本接口里表示"演示口令不对"，不是"需要登录"，所以不走页面公共的 api()
 *     （它会把 403 统一改写成登录提示）。
 */
(function () {
  'use strict';
  var FORCE = /[?&]vlm=1(&|$)/.test(location.search);   // 调试：未配置视觉模型时也渲染（只能看到「未接入」提示）
  var CODE_KEY = 'cvv_code';
  var S = { rules: [], custom: null, rule: '', img: '', locked: false, configured: false, busy: false, last: null };

  var INTRO = '给一张<b>现场实拍</b>的画面、选一条规则，视觉模型当场判定。' +
    '<b>违规</b> → 写入下方事件库、进台账、计入权益包用量与验收；<b>未见违规 / 不确定</b> → 不生成事件、不打扰店主。<br>' +
    '封闭类别（烟火、安全帽、闯入）由专用模型负责；这一层管它们做不到的——<b>任意一句话规则，当场判定，不用训练</b>。<br>' +
    '画面只在你的浏览器里预览，服务器不保存原图（事件引用记为 <code>live://</code>）；置信度不足自动判「不确定」转人工。' +
    '演示阶段判定走云端视觉模型（替身），真机阶段同一接口落到主机端侧推理、原片不出场地。';

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function val(id) { var el = $(id); return el ? String(el.value || '').trim() : ''; }
  // 本接口的状态码有业务含义（403 口令 / 429 限额 / 503 未配置），响应体一律读出来交给 errHtml
  function call(path, body) {
    var opt = { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' } };
    if (body) opt.body = JSON.stringify(body);
    return fetch(path, opt).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) { return j && typeof j === 'object' ? j : {}; });
    });
  }
  function msg(t) { var m = $('cvvMsg'); if (m) m.textContent = t || ''; }
  function code() { var el = $('cvvCode'); return el ? el.value : (sessionStorage.getItem(CODE_KEY) || ''); }

  function boot() {
    var host = $('pane7');
    if (!host) return;                                   // 不是工作台：不做任何事
    call('/api/curve2/vlm/status').then(function (s) {
      if (!s || !s.ok) return;                           // 接口不存在或异常：当作没有这个模块，页面保持原样
      if (!s.configured && !FORCE) return;               // 未配置视觉模型：整卡不显示，页面与没有这个模块时完全一样
      S.rules = s.rules || []; S.custom = s.custom || null;
      S.locked = !!s.locked; S.configured = !!s.configured;
      S.rule = S.rules.length ? S.rules[0].id : 'custom';
      render(s);
    }).catch(function () {});
  }

  function tpl(s) {
    var tag = s.configured
      ? '<span class="pill ok">现场可试 · 实时推理</span>'
      : '<span class="pill warn">未接入</span>';
    var model = s.configured && s.model ? ' <span class="pill info">' + esc(s.model) + '</span>' : '';
    return '' +
      '<h3>AI 视觉复核员 ' + tag + '</h3>' +
      '<div class="hint">' + INTRO + model + '</div>' +
      '<div id="cvvRules" style="margin-top:10px"></div>' +
      '<div class="row" id="cvvCustomRow" style="display:none;margin-top:2px">' +
        '<div style="flex:1 1 420px"><label>用一句话写规则（2–60 字）</label>' +
        '<input id="cvvCustom" maxlength="60" placeholder="如：有人没戴安全帽 / 有人穿红色衣服 / 门口堆了箱子" style="width:100%"></div></div>' +
      '<div class="cvv-grid">' +
        '<div><label>现场画面</label>' +
          '<div class="cvv-drop" id="cvvDrop" tabindex="0" role="button" aria-label="选择或粘贴一张现场画面">' +
            '<div id="cvvDropHint" class="hint">点击选图 · 拖入图片 · Ctrl+V 粘贴截图<br>手机打开本页可直接拍照</div>' +
            '<img id="cvvImg" alt="待复核的现场画面" style="display:none"></div>' +
          '<div class="row" style="margin-top:8px;flex-wrap:wrap;align-items:flex-end">' +
            '<div style="flex:0 0 auto"><label style="visibility:hidden">.</label><br>' +
              '<button type="button" class="ghost" id="cvvCam">拍照</button> ' +
              '<button type="button" class="ghost" id="cvvPick">选图</button></div>' +
            '<div style="flex:0 0 190px"><label>事件落到哪家店</label><input id="cvvStore" class="mono"></div>' +
            '<div style="flex:0 0 auto"><label style="visibility:hidden">.</label><br>' +
              '<button type="button" class="btn2" id="cvvRun" disabled>让 AI 复核</button></div>' +
          '</div>' +
          '<div class="hint" id="cvvMsg" style="margin-top:4px"></div>' +
          (s.locked ? '<div class="row" style="margin-top:4px"><div style="flex:0 0 200px"><label>演示口令</label>' +
            '<input id="cvvCode" type="password" autocomplete="off" placeholder="由演示方提供"></div></div>' : '') +
          '<input type="file" id="cvvFileCam" accept="image/*" capture="environment" style="display:none">' +
          '<input type="file" id="cvvFilePick" accept="image/*" style="display:none">' +
        '</div>' +
        '<div><label>判定</label><div id="cvvOut" class="hint"></div></div>' +
      '</div>';
  }

  function css() {
    var st = document.createElement('style');
    st.textContent =
      '.cvv-grid{display:grid;grid-template-columns:minmax(0,5fr) minmax(0,7fr);gap:14px;margin-top:10px}' +
      '@media(max-width:900px){.cvv-grid{grid-template-columns:1fr}}' +
      '.cvv-drop{position:relative;border:1px dashed #3b3f4d;border-radius:10px;min-height:150px;display:flex;align-items:center;justify-content:center;cursor:pointer;background:#0f1118;overflow:hidden;text-align:center;padding:10px;color:#9aa0ad;font-size:13px}' +
      '.cvv-drop.on{border-color:#8b5cf6}' +
      '.cvv-drop img{max-width:100%;max-height:280px;border-radius:6px;display:block}' +
      '.cvv-chip{display:inline-block;margin:0 6px 6px 0;padding:5px 11px;border:1px solid #2a2e3a;border-radius:999px;background:#12141a;color:#c6cad4;font:12px/1.6 inherit;cursor:pointer}' +
      '.cvv-chip.on{border-color:#8b5cf6;color:#fff;background:#1b1630}' +
      '.cvv-row{margin-top:5px;font-size:13px;line-height:1.7}' +
      '.cvv-k{display:inline-block;min-width:60px;color:#9aa0ad;font-size:12px;margin-right:6px}';
    document.head.appendChild(st);
  }

  function render(s) {
    var host = $('pane7');
    var card = document.createElement('div');
    card.className = 'card card-accent'; card.id = 'cvvCard';
    card.innerHTML = tpl(s);
    css();
    host.insertBefore(card, host.children[1] || null);     // 放在「事件库，不是云录像」之后：先讲道理，再现场判定
    var store = $('cvvStore');
    if (store) store.value = val('eCust') || 'AI视觉复核演示店';
    var rules = S.rules.slice();
    if (S.custom) rules.push({ id: 'custom', label: S.custom.label || '自定义规则' });
    $('cvvRules').innerHTML = '<label>规则</label><br>' + rules.map(function (r) {
      return '<button type="button" class="cvv-chip' + (r.id === S.rule ? ' on' : '') + '" data-rule="' + esc(r.id) + '">' + esc(r.label) + '</button>';
    }).join('');
    $('cvvRules').addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('[data-rule]') : null;
      if (!b) return;
      S.rule = b.getAttribute('data-rule');
      Array.prototype.forEach.call($('cvvRules').querySelectorAll('.cvv-chip'), function (c) { c.className = 'cvv-chip' + (c === b ? ' on' : ''); });
      $('cvvCustomRow').style.display = S.rule === 'custom' ? '' : 'none';
      if (S.rule === 'custom') $('cvvCustom').focus();
      sync();
    });
    $('cvvDrop').addEventListener('click', function () { $('cvvFilePick').click(); });
    $('cvvDrop').addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('cvvFilePick').click(); } });
    $('cvvPick').addEventListener('click', function () { $('cvvFilePick').click(); });
    $('cvvCam').addEventListener('click', function () { $('cvvFileCam').click(); });
    ['cvvFileCam', 'cvvFilePick'].forEach(function (id) {
      $(id).addEventListener('change', function (e) { readFile(e.target.files && e.target.files[0]); e.target.value = ''; });
    });
    var drop = $('cvvDrop');
    drop.addEventListener('dragover', function (e) { e.preventDefault(); });
    drop.addEventListener('drop', function (e) {
      e.preventDefault();
      readFile(e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]);
    });
    document.addEventListener('paste', function (e) {
      // 只在卡片可见（当前停在②页签）且剪贴板里确实是图片时接管，不影响任何文字粘贴
      if (!card.offsetParent) return;
      var items = (e.clipboardData && e.clipboardData.items) || [];
      for (var i = 0; i < items.length; i++) {
        if (items[i].kind === 'file' && /^image\//.test(items[i].type)) { e.preventDefault(); readFile(items[i].getAsFile()); return; }
      }
    });
    ['cvvCustom', 'cvvStore', 'cvvCode'].forEach(function (id) {
      var el = $(id); if (!el) return;
      el.addEventListener('input', sync);
      el.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !$('cvvRun').disabled) run(); });
    });
    $('cvvRun').addEventListener('click', run);
    var out = $('cvvOut');
    if (!S.configured) {
      out.innerHTML = '<span class="pill warn">视觉模型未接入</span> 当前环境没有配置视觉模型（<code>VLM_MODEL</code>）。' +
        '配置前这张卡不会对访客显示；现在只是用 <code>?vlm=1</code> 预览它的位置。';
      return;
    }
    out.innerHTML = '等待画面与规则… 建议：先用一张<b>没违规</b>的画面看它会不会乱报，再换一张<b>违规</b>的看它能不能抓到。';
    sync();
  }

  function sync() {
    var b = $('cvvRun'); if (!b) return;
    b.disabled = S.busy || !S.configured || !S.img || (S.locked && !code()) || (S.rule === 'custom' && val('cvvCustom').length < 2);
  }

  function setImage(uri) {
    S.img = uri || '';
    var img = $('cvvImg'), hint = $('cvvDropHint');
    if (S.img) { img.src = S.img; img.style.display = 'block'; hint.style.display = 'none'; $('cvvDrop').classList.add('on'); }
    else { img.removeAttribute('src'); img.style.display = 'none'; hint.style.display = ''; $('cvvDrop').classList.remove('on'); }
    sync();
  }

  function readFile(file) {
    if (!file) return;
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) {
      msg(/heic|heif/i.test(file.type + ' ' + file.name)
        ? 'iPhone 的 HEIC 格式浏览器解不开：请用手机浏览器打开本页直接拍照，或先转成 JPG。'
        : '只支持 JPG / PNG / WebP 图片。');
      return;
    }
    if (file.size > 15 * 1024 * 1024) { msg('图片超过 15MB，请换一张。'); return; }
    downscale(file).then(function (uri) { setImage(uri); msg(''); }).catch(function () { msg('这张图浏览器解不开，请换一张。'); });
  }

  // 长边压到 1280、JPEG 0.82：手机原图 4–8MB 直接上传既慢又贵，而判定不需要那么高的分辨率
  function downscale(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () {
        try {
          var w = img.naturalWidth, h = img.naturalHeight;
          if (!w || !h) throw new Error('empty');
          var k = Math.min(1, 1280 / Math.max(w, h));
          var c = document.createElement('canvas');
          c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
          var q = 0.82, out = c.toDataURL('image/jpeg', q);
          while (out.length > 2600000 && q > 0.4) { q -= 0.15; out = c.toDataURL('image/jpeg', q); }   // 服务端上限 2MB
          resolve(out);
        } catch (e) { reject(e); } finally { URL.revokeObjectURL(url); }
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('decode')); };
      img.src = url;
    });
  }

  function row(k, v) { return v ? '<div class="cvv-row"><span class="cvv-k">' + k + '</span>' + esc(v) + '</div>' : ''; }

  function run() {
    if (S.busy || !S.configured || !S.img) return;
    S.busy = true; sync(); msg('');
    var out = $('cvvOut');
    out.className = 'hint';
    out.innerHTML = '<span class="pill info">复核中…</span> 正在把画面送给视觉模型判定，通常 3–10 秒';
    call('/api/curve2/vlm/review', { rule: S.rule, custom: val('cvvCustom'), store: val('cvvStore'), image: S.img, code: code() })
      .then(show).catch(function () {
        out.innerHTML = '<span class="pill bad">请求失败</span> 网络或服务异常，本次没有判定结果。';
      }).then(function () { S.busy = false; sync(); });
  }

  function errHtml(r) {
    var why = r && r.reason;
    if (why === 'VLM_NOT_CONFIGURED') return '<span class="pill warn">视觉模型未接入</span> 当前环境没有配置视觉模型，本卡暂不可用。';
    if (why === 'VLM_CODE_REQUIRED' || why === 'VLM_CODE_INVALID') {
      var el = $('cvvCode'); if (el) el.focus();
      return '<span class="pill warn">' + (why === 'VLM_CODE_INVALID' ? '口令不正确' : '需要演示口令') + '</span> ' + esc(r.hint || '请输入演示方提供的口令。');
    }
    if (why === 'VLM_RATE_LIMITED' || why === 'VLM_DAILY_CAP') return '<span class="pill warn">已达调用上限</span> ' + esc(r.hint || '请稍后再试。');
    if (why === 'VLM_UNAVAILABLE') return '<span class="pill bad">视觉模型暂不可用</span> ' + esc(r.hint || '') + ' 这里不会用脚本结果代替。';
    if (why === 'VLM_BAD_OUTPUT' || why === 'VLM_CALL_FAILED') return '<span class="pill bad">这次没有可用结果</span> ' + esc(r.hint || '') + ' 不计入事件。';
    if (why === 'VLM_RULE_REQUIRED' || why === 'VLM_RULE_UNKNOWN' || why === 'VLM_STORE_REQUIRED') return '<span class="pill warn">信息不全</span> ' + esc(r.hint || '');
    if (/^VLM_IMAGE_/.test(why || '')) return '<span class="pill warn">图片不合格</span> ' + esc(r.hint || '请换一张 JPG / PNG / WebP。');
    return '<span class="pill bad">失败</span> ' + esc((r && (r.hint || r.error)) || '未知错误');
  }

  function show(r) {
    var out = $('cvvOut');
    if (!r || !r.ok) { out.className = 'hint'; out.innerHTML = errHtml(r); return; }
    S.last = r;
    var cls = r.verdict === 'violation' ? 'bad' : r.verdict === 'pass' ? 'ok' : 'warn';
    var head = r.verdict === 'violation' ? '规则被触发 · 生成事件' : r.verdict === 'pass' ? '未见违规 · 不生成事件' : '不确定 · 转人工';
    var h = '<span class="pill ' + cls + '">' + head + '</span> <span class="hint">置信度 ' + Math.round(Number(r.confidence) * 100) + '%</span>';
    if (r.downgraded) {
      h += '<div class="hint" style="margin-top:4px">模型原判「' + esc(r.model_verdict || '?') + '」，但置信度不到 60%——服务器把它降为不确定：<b>宁可少报，不硬编结论</b>。</div>';
    }
    h += row('画面里', r.observed) + row('依据', r.evidence);
    if (r.tags && r.tags.length) {
      h += '<div class="cvv-row"><span class="cvv-k">检索标签</span>' + r.tags.map(function (t) {
        return '<span class="pill info" style="margin-right:4px">' + esc(t) + '</span>';
      }).join('') + '</div>';
    }
    if (r.verdict === 'violation') h += row('处置建议', r.suggestion || '按整改清单处理并在 App 内确认');
    h += '<div class="hint" style="margin-top:6px">规则：' + esc(r.rule && r.rule.question) + '<br>模型 ' + esc(r.model) + ' · ' +
      (Number(r.ms) / 1000).toFixed(1) + ' 秒' + (r.attempts > 1 ? ' · 重试 1 次' : '') + ' · 原图未留存</div>';
    if (r.event || r.ledger) h += chain(r);
    out.className = ''; out.innerHTML = h;
    var b = $('cvvChain'); if (b) b.addEventListener('click', showInLedgers);
  }

  function chain(r) {
    var ev = r.event
      ? '事件 <b>#' + esc(r.event.id) + '</b> 已写入事件库（' + esc(r.event.event_type) + ' · 有效）'
      : '事件库：未写入' + (r.event_error ? '（入库失败：' + esc(r.event_error) + '）' : '');
    var lg = r.ledger ? '台账已记 1 笔' : '台账未记' + (r.ledger_error ? '（' + esc(r.ledger_error) + '）' : '');
    // 一次判定只影响验收里的「有效事件率」这一项。不先说清，观众看到下方总结论是「未通过」，
    // 会误读成"AI 判对了却被打回"——其实是日报要连续 7 日、整改要闭环，新店第一天本来就没有。
    return '<div style="margin-top:8px;border-left:2px solid #8b5cf6;padding:6px 10px;background:#14101f;border-radius:0 8px 8px 0">' +
      '<b>这条判定进了哪些账</b><br><span class="hint">' + ev + ' → ' + lg + '。</span>' +
      (r.event ? '<br><span class="hint">它直接影响下方验收里的<b>有效事件率</b>（需 ≥85%）。连续 7 日日报与整改闭环靠日常运营积累，一次判定凑不出来——新店看到验收总结论「未通过」是正常的。</span>' +
        '<br><button type="button" class="ghost" id="cvvChain" style="margin-top:6px">到下方事件库与验收里看 →</button>' : '') +
      '</div>';
  }

  // 把工作台下方的三块账切到这家店：事件表、验收判定、权益包用量——用的是页面自己的函数与口径
  function showInLedgers() {
    var r = S.last; if (!r) return;
    var store = val('cvvStore');
    if ($('eCust')) $('eCust').value = store;
    if ($('ePack') && r.rule && r.rule.pack) $('ePack').value = r.rule.pack;
    if ($('aiCust')) $('aiCust').value = store;
    ['loadEvents', 'runAcceptance', 'loadAi'].forEach(function (fn) {
      try { if (typeof window[fn] === 'function') window[fn](); } catch (e) { /* 某一块账刷不出来不影响其它两块 */ }
    });
    var target = $('eCust') && $('eCust').closest('.card');
    if (target && target.scrollIntoView) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
