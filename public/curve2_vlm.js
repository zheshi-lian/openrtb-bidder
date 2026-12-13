/* curve2_vlm.js —— 第二曲线实验模块 · AI 视觉复核员（工作台增强，自包含）
 *
 * 为什么是独立文件（2026-12-13）：工作台主文件已经 1800 行，且这条能力是可选的——
 * 没配视觉模型时整个卡片不出现。自成一个文件，主文件只需一行 <script>，开关全在后端 status。
 *
 * 这张卡回答的是演示里被问得最多的一句话："你们说 AI 能看懂，哪儿呢？"
 *   一张现场画面 + 一条规则 → 视觉模型实时判定 → 违规才写入事件库 → 台账 / 验收 / 权益包用量跟着变。
 *   判定是真的，后面的账才有意义；判定不是真的（灌出来的事件），后面的账再精确也是沙盘。
 *
 * 2026-12-13 重排（用户问："这些监控摄像机都能做，优势在哪"）：
 *   安全帽、烟火、闯入这些，专用算法做得更好，拿它们当主演只会换来"这我们早就有"。
 *   视觉模型真正胜过结构化的只有四处，卡片每一处都要看得见、点得着：
 *     ① 长尾规则零成本上线 —— 按场景给长尾规则当主演，传统 7 条降为对照组；
 *        每条规则旁边写明"传统算法要怎么配"，自定义规则可以现场出题。
 *     ② 带语境的复合判断 —— 判定结果分两层并排：标签层（画面里有什么）和规则层（目标之间的关系/状态）。
 *     ③ 带解释的结论 —— 依据、置信度、处置建议；处置建议可以一键带进整改闭环，不是看完就没了。
 *     ④ 一个模型跨场景 —— 顶部实时计数：1 个模型、本会话判了几条规则、跨了几个场景，没有训练任何一条。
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
  var S = { scenes: [], classic: [], custom: null, scene: '', rule: '', img: '', locked: false, configured: false, busy: false, last: null,
            model: '', ran: {}, packs: {} };

  var INTRO = '演示阶段判定走云端视觉模型（替身），画面会发给模型服务商；真机阶段同一接口落到<b>主机端侧推理，原片不出场地</b>。' +
    '画面只在你的浏览器里预览，服务器不保存原图；置信度不足自动判「不确定」转人工。';

  // 分工：专用算法负责不漏，这一层负责看懂。位置摆错了，观众会拿它和摄像机比速度、比价格。
  var PIPE = [
    ['摄像机端侧算法', '全天候 · 毫秒级 · 管得住"有没有"'],
    ['报警截图', '只在报警时取一张，不是全量视频流'],
    ['视觉复核员', '按一句话判"算不算违规"'],
    ['事件 · 处置 · 验收', '判定进账，不是看完就结束']
  ];

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function val(id) { var el = $(id); return el ? String(el.value || '').trim() : ''; }
  function keys(o) { var a = []; for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) a.push(k); return a; }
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
      S.scenes = s.scenes || []; S.classic = s.classic || []; S.custom = s.custom || null;
      S.locked = !!s.locked; S.configured = !!s.configured; S.model = s.model || '';
      S.scene = S.scenes.length ? S.scenes[0].code : 'custom';
      S.rule = 'custom';                                 // 主演是"现场出题"：让观众自己说一条他的摄像机做不了的规则
      render(s);
    }).catch(function () {});
  }

  function sceneRules() { var sc = sceneOf(S.scene); return sc ? sc.rules : []; }
  function sceneOf(code) { for (var i = 0; i < S.scenes.length; i++) if (S.scenes[i].code === code) return S.scenes[i]; return null; }

  function tpl(s) {
    var tag = s.configured
      ? '<span class="pill ok">现场可试 · 实时推理</span>'
      : '<span class="pill warn">未接入</span>';
    return '' +
      '<h3>AI 视觉复核员 ' + tag + '</h3>' +
      '<div class="cvv-pipe">' + PIPE.map(function (p) {
        return '<div class="cvv-step"><b>' + esc(p[0]) + '</b><span>' + esc(p[1]) + '</span></div>';
      }).join('<i>→</i>') + '</div>' +
      '<div class="cvv-stat" id="cvvStat"></div>' +

      // ① 长尾规则零成本上线 + ④ 一个模型跨场景
      '<div class="cvv-sec"><b>① 换个场景、换条规则，不用训练</b>' +
        '<span class="hint">下面每条规则都没有为它采集样本、训练算法或下发配置。换一家店、换一条规矩，改一句话就行。</span></div>' +
      '<label>场景</label><div id="cvvScenes" class="cvv-chips"></div>' +
      '<div id="cvvRules"></div>' +
      '<div class="row" style="margin-top:4px;align-items:flex-end">' +
        '<div style="flex:1 1 420px"><label>现场出题：用一句话写你的摄像机做不了的规则（2–60 字）</label>' +
        '<input id="cvvCustom" maxlength="60" placeholder="如：纸箱挡住了消火栓 / 有人坐在安全出口 / 货架上的商品倒放了" style="width:100%"></div></div>' +
      '<div class="cvv-vs" id="cvvVs"></div>' +
      '<details class="cvv-classic"><summary>对照组：专用算法已经做得很好的规则（安全帽、烟火、闯入…）</summary>' +
        '<div class="hint">这些交给摄像机端侧算法——全天候、毫秒级、不按次付费。视觉模型在这里不比它强，只做"报警后看一眼"。</div>' +
        '<div id="cvvClassic" class="cvv-chips" style="margin-top:6px"></div></details>' +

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
      '</div>' +
      '<div class="hint" style="margin-top:10px">' + INTRO + '</div>';
  }

  function css() {
    var st = document.createElement('style');
    st.textContent =
      '.cvv-grid{display:grid;grid-template-columns:minmax(0,5fr) minmax(0,7fr);gap:14px;margin-top:10px}' +
      '@media(max-width:900px){.cvv-grid{grid-template-columns:1fr}}' +
      '.cvv-drop{position:relative;border:1px dashed #3b3f4d;border-radius:10px;min-height:150px;display:flex;align-items:center;justify-content:center;cursor:pointer;background:#0f1118;overflow:hidden;text-align:center;padding:10px;color:#9aa0ad;font-size:13px}' +
      '.cvv-drop.on{border-color:#8b5cf6}' +
      '.cvv-drop img{max-width:100%;max-height:280px;border-radius:6px;display:block}' +
      '.cvv-chips{display:flex;flex-wrap:wrap;gap:6px;margin:4px 0 8px}' +
      '.cvv-chip{display:inline-block;padding:5px 11px;border:1px solid #2a2e3a;border-radius:999px;background:#12141a;color:#c6cad4;font:12px/1.6 inherit;cursor:pointer}' +
      '.cvv-chip.on{border-color:#8b5cf6;color:#fff;background:#1b1630}' +
      '.cvv-chip.done::after{content:" ✓";color:#34d399}' +
      '.cvv-row{margin-top:5px;font-size:13px;line-height:1.7}' +
      '.cvv-k{display:inline-block;min-width:60px;color:#9aa0ad;font-size:12px;margin-right:6px}' +
      '.cvv-pipe{display:flex;flex-wrap:wrap;align-items:stretch;gap:6px;margin:8px 0 10px}' +
      '.cvv-step{flex:1 1 150px;border:1px solid #2a2e3a;border-radius:8px;padding:6px 10px;font-size:12px;line-height:1.5;background:#12141a}' +
      '.cvv-step b{display:block;color:#e6e8ee}.cvv-step span{color:#9aa0ad}' +
      '.cvv-step.hot{border-color:#8b5cf6;background:#1b1630}' +
      '.cvv-pipe i{align-self:center;color:#8b5cf6;font-style:normal}' +
      '.cvv-stat{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:10px}' +
      '.cvv-num{flex:1 1 120px;border:1px solid #2a2e3a;border-radius:8px;padding:6px 10px;background:#0f1118}' +
      '.cvv-num b{display:block;font-size:20px;line-height:1.2;color:#c4b5fd}' +
      '.cvv-num span{font-size:12px;color:#9aa0ad}' +
      '.cvv-sec{margin-top:8px;font-size:13px}.cvv-sec span{display:block;margin:2px 0 8px}' +
      '.cvv-tail{font-size:12px;color:#9aa0ad;line-height:1.6;margin:0 0 8px;padding:6px 10px;border-left:2px solid #8b5cf6;background:#14101f;border-radius:0 8px 8px 0}' +
      '.cvv-vs{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:8px;font-size:12.5px;line-height:1.6}' +
      '@media(max-width:700px){.cvv-vs{grid-template-columns:1fr}}' +
      '.cvv-vs>div{border:1px solid #2a2e3a;border-radius:8px;padding:6px 10px}' +
      '.cvv-vs b{display:block;font-size:12px;margin-bottom:2px}' +
      '.cvv-vs .old b{color:#9aa0ad}.cvv-vs .new{border-color:#8b5cf6;background:#1b1630}.cvv-vs .new b{color:#c4b5fd}' +
      '.cvv-classic{margin-top:10px;font-size:13px}.cvv-classic summary{cursor:pointer;color:#c6cad4}' +
      '.cvv-layers{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:8px}' +
      '@media(max-width:700px){.cvv-layers{grid-template-columns:1fr}}' +
      '.cvv-layer{border:1px solid #2a2e3a;border-radius:8px;padding:7px 10px;font-size:12.5px;line-height:1.6}' +
      '.cvv-layer b{display:block;font-size:12px;color:#9aa0ad;margin-bottom:3px}' +
      '.cvv-layer.new{border-color:#8b5cf6;background:#1b1630}.cvv-layer.new b{color:#c4b5fd}';
    document.head.appendChild(st);
  }

  function chip(cls, attr, text) {
    return '<button type="button" class="' + cls + '" ' + attr + '>' + esc(text) + '</button>';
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
    drawScenes(); drawRules(); drawClassic(); drawVs(); drawStat();
    $('cvvScenes').addEventListener('click', function (e) { pick(e, 'data-scene', function (v) { S.scene = v; S.rule = 'custom'; }); });
    $('cvvRules').addEventListener('click', function (e) { pick(e, 'data-rule', function (v) { S.rule = v; }); });
    $('cvvClassic').addEventListener('click', function (e) { pick(e, 'data-classic', function (v) { S.rule = v; }); });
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
      el.addEventListener('input', function () { if (id === 'cvvCustom') { S.rule = 'custom'; refresh(); } else sync(); });
      el.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !$('cvvRun').disabled) run(); });
    });
    $('cvvRun').addEventListener('click', run);
    var out = $('cvvOut');
    if (!S.configured) {
      out.innerHTML = '<span class="pill warn">视觉模型未接入</span> 当前环境没有配置视觉模型（<code>VLM_MODEL</code>）。' +
        '配置前这张卡不会对访客显示；现在只是用 <code>?vlm=1</code> 预览它的位置。';
      return;
    }
    out.innerHTML = '等待画面与规则… 建议：先让观众<b>自己出一条规则</b>，再用一张<b>没违规</b>的画面看它会不会乱报。';
    sync();
  }

  // 场景 / 规则 chip 的统一点击处理：apply 返回 false 表示这次点击不生效
  function pick(e, attr, apply) {
    var b = e.target.closest ? e.target.closest('[' + attr + ']') : null;
    if (!b) return;
    if (apply(b.getAttribute(attr)) === false) return;
    refresh();
  }
  function refresh() { drawScenes(); drawRules(); drawClassic(); drawVs(); sync(); }

  function drawScenes() {
    var el = $('cvvScenes'); if (!el) return;
    el.innerHTML = S.scenes.map(function (sc) {
      return chip('cvv-chip' + (sc.code === S.scene ? ' on' : ''), 'data-scene="' + esc(sc.code) + '"', sc.name);
    }).join('');
  }

  function drawRules() {
    var el = $('cvvRules'); if (!el) return;
    var rules = sceneRules();
    el.innerHTML = '<label>这个场景里的长尾规则</label><div class="cvv-chips">' + rules.map(function (r) {
      return chip('cvv-chip' + (r.id === S.rule ? ' on' : '') + (S.ran[r.id] ? ' done' : ''), 'data-rule="' + esc(r.id) + '"', r.label);
    }).join('') + '</div>';
  }

  function drawClassic() {
    var el = $('cvvClassic'); if (!el) return;
    el.innerHTML = S.classic.map(function (r) {
      return chip('cvv-chip' + (r.id === S.rule ? ' on' : '') + (S.ran[r.id] ? ' done' : ''), 'data-classic="' + esc(r.id) + '"', r.label);
    }).join('');
  }

  // ① 的核心：同一条规则，传统算法要怎么配 vs 这里要做什么。只陈述配置工作量，不说传统"做不了"。
  function drawVs() {
    var el = $('cvvVs'); if (!el) return;
    var r = currentRule(), old, isClassic = !!(r && !r.tail);
    if (!r) old = '采集现场样本 → 标注 → 训练或配置算法 → 逐路下发 → 验收。每加一条规则、每换一家店走一遍。';
    else if (r.tail) old = r.tail + '。';
    else old = '这条专用算法已经覆盖，端侧全天候在跑，比视觉模型快、便宜、稳定——视觉模型只适合在它报警后复核一张截图。';
    // 对照组不能写"一句话立刻可判"——那是拿视觉模型的短处去碰专用算法的长处
    var now = isClassic
      ? '不管这条规则的全天候值守，只看专用算法报警后送来的那一张截图：画面里确实发生了才放行成事件，看错了就拦下。'
      : '写一句话，立刻可判；改规矩只改这句话，不用重新训练或下发。代价：一张图要几秒、按次付费，所以只判报警截图，不跑全量视频。';
    el.innerHTML = '<div class="old"><b>传统智能（结构化）上线这条规则</b>' + esc(old) + '</div>' +
      '<div class="new"><b>视觉复核员</b>' + esc(now) + '</div>';
  }

  function currentRule() {
    var i, list = sceneRules();
    for (i = 0; i < list.length; i++) if (list[i].id === S.rule) return list[i];
    for (i = 0; i < S.classic.length; i++) if (S.classic[i].id === S.rule) return S.classic[i];
    return null;
  }

  // ④ 的核心：一个模型跑了几条规则、跨了几个场景。只统计本会话真实判过的，不预先填数。
  function drawStat() {
    var el = $('cvvStat'); if (!el) return;
    var nr = keys(S.ran).length, np = keys(S.packs).length;
    el.innerHTML =
      '<div class="cvv-num"><b>1</b><span>个模型' + (S.model ? '（' + esc(S.model) + '）' : '') + '</span></div>' +
      '<div class="cvv-num"><b>' + np + '</b><span>个场景已判过</span></div>' +
      '<div class="cvv-num"><b>' + nr + '</b><span>条规则已判过</span></div>' +
      '<div class="cvv-num"><b>0</b><span>条规则做过训练或下发</span></div>';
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
    out.innerHTML = '<span class="pill info">复核中…</span> 正在把这一张画面送给视觉模型判定，通常 2–5 秒';
    call('/api/curve2/vlm/review', { rule: S.rule, custom: val('cvvCustom'), scene: S.scene, store: val('cvvStore'), image: S.img, code: code() })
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
    S.ran[r.rule.id === 'custom' ? 'custom:' + r.rule.question : r.rule.id] = 1;
    S.packs[r.scene.code] = 1;
    drawStat(); refresh();
    var cls = r.verdict === 'violation' ? 'bad' : r.verdict === 'pass' ? 'ok' : 'warn';
    var head = r.verdict === 'violation' ? '规则被触发 · 生成事件' : r.verdict === 'pass' ? '未见违规 · 不生成事件' : '不确定 · 转人工';
    var h = '<span class="pill ' + cls + '">' + head + '</span> <span class="hint">置信度 ' + Math.round(Number(r.confidence) * 100) + '%</span>';
    if (r.downgraded) {
      h += '<div class="hint" style="margin-top:4px">模型原判「' + esc(r.model_verdict || '?') + '」，但置信度不到 60%——服务器把它降为不确定：<b>宁可少报，不硬编结论</b>。</div>';
    }

    // ② 标签层 vs 规则层：标签层只有"有什么"，判定来自规则层。两层并排，观众才看得出差在哪。
    var facts = (r.facts || []).map(function (f) { return '<span class="pill info" style="margin:0 4px 4px 0">' + esc(f) + '</span>'; }).join('');
    h += '<div class="cvv-layers">' +
      '<div class="cvv-layer"><b>标签层 · 画面里有什么</b>' + (facts || '<span class="hint">模型没有给出目标清单</span>') +
        '<div class="hint" style="margin-top:4px">传统结构化输出的就是这一层：目标和属性。光有这些，得不出下面那条判定。</div></div>' +
      '<div class="cvv-layer new"><b>规则层 · 它们之间是什么关系</b>' +
        esc(r.evidence || '模型没有给出依据') + '<div class="hint" style="margin-top:4px">' + esc(r.observed) + '</div></div>' +
      '</div>';

    // ③ 带解释的结论：处置建议可以带进整改闭环
    if (r.verdict === 'violation') {
      h += row('处置建议', r.suggestion || '按整改清单处理并在 App 内确认');
    }
    if (r.tags && r.tags.length) {
      h += '<div class="cvv-row"><span class="cvv-k">检索标签</span>' + r.tags.map(function (t) {
        return '<span class="pill info" style="margin-right:4px">' + esc(t) + '</span>';
      }).join('') + '</div>';
    }
    h += '<div class="hint" style="margin-top:6px">规则：' + esc(r.rule && r.rule.question) + '（' + esc(r.scene && r.scene.name) + '）<br>' +
      (Number(r.ms) / 1000).toFixed(1) + ' 秒' + (r.attempts > 1 ? ' · 重试 1 次' : '') + ' · 这条规则没有做任何训练 · 原图未留存</div>';
    if (r.event || r.ledger) h += chain(r);
    out.className = ''; out.innerHTML = h;
    var b = $('cvvChain'); if (b) b.addEventListener('click', showInLedgers);
    var fx = $('cvvFix'); if (fx) fx.addEventListener('click', fix);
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
      (r.event ? '<br><span class="hint">处置建议可以一键带进整改闭环（右侧按钮）；闭环后才计入整改闭环率。</span>' +
        '<br><button type="button" class="ghost" id="cvvChain" style="margin-top:6px">到下方事件库里看 →</button>' +
        ' <button type="button" class="ghost" id="cvvFix" style="margin-top:6px">按这条建议闭环处置</button>' : '') +
      '</div>';
  }

  // ③ 的落点：用模型给的处置建议走页面自己的整改闭环接口（/api/smb-event/resolve），不是另记一笔账
  function fix() {
    var r = S.last; if (!r || !r.event) return;
    var btn = $('cvvFix'); if (btn) btn.disabled = true;
    msg('正在闭环处置事件 #' + r.event.id + '…');
    call('/api/smb-event/resolve', { customer: val('cvvStore'), event_id: r.event.id, note: 'AI 复核建议：' + (r.suggestion || '按整改清单处理并在 App 内确认') })
      .then(function (j) {
        if (j && j.ok) { msg('事件 #' + r.event.id + ' 已闭环，处置记录里写的是模型给的这条建议。下方事件表刷新后可见。'); if (btn) btn.style.display = 'none'; }
        else { msg('闭环失败：' + ((j && (j.reason || j.error)) || '未知原因')); if (btn) btn.disabled = false; }
        if (typeof window.loadEvents === 'function') { try { window.loadEvents(); } catch (e) { /* 事件表刷不出来不影响闭环本身 */ } }
      }).catch(function () { msg('闭环请求失败，事件仍是待处理。'); if (btn) btn.disabled = false; });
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

/* 这个文件不自带版本号。引用处必须带 ?v=，改了内容就要换——否则访客看到的是一年前的旧缓存。 */
