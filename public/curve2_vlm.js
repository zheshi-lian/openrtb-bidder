/* curve2_vlm.js —— 第二曲线实验模块 · AI 视觉复核员（工作台增强，自包含）
 *
 * 为什么是独立文件（2026-12-13）：工作台主文件已经 1800 行，且这条能力是可选的——
 * 没配视觉模型时整个卡片不出现。自成一个文件，主文件只需一行 <script>，开关全在后端 status。
 *
 * 这张卡回答的是演示里被问得最多的一句话："你们说 AI 能看懂，哪儿呢？"
 *   一张现场画面 + 一条规则 → 视觉模型实时判定 → 违规才写入事件库 → 台账 / 验收 / 权益包用量跟着变。
 *   判定是真的，后面的账才有意义；判定不是真的（灌出来的事件），后面的账再精确也是沙盘。
 *
 * 2026-12-13 两次重排（用户先问"这些监控摄像机都能做，优势在哪"，再看了一版后说"目前只看到 AI 复核"）：
 *   第一版只是把长尾规则放到了前面。优势埋在交互里：只有第一条带编号，其余要判完一张图才出现，
 *   卡片还超过一屏。观众看不出来"这是四条优势"，只看到一个复核工具。
 *   现在这版：卡片最上面固定放四块「优势卡」，每块有编号、一句话、一个"看这一条"按钮；
 *   另有「一键演示四处优势」，按顺序把四条跑一遍，跑到哪条亮哪条。
 *   结果区里的标签层、处置建议、跨场景计数也都带着同样的编号，观众随时知道自己在看第几条。
 *
 *   视觉模型真正胜过结构化的只有四处，其余地方（定位、计数、轨迹、车牌、延迟、单路成本、确定性）结构化都赢：
 *     ① 长尾规则零成本上线 —— 传统每条都要采集、训练、下发；这里改一句话。
 *     ② 带语境的复合判断 —— 结构化给"有什么"，这里给"它们之间是什么关系"。
 *     ③ 带解释的结论 —— 依据、置信度、处置建议，并能一键进整改闭环。
 *     ④ 一个模型跨场景 —— 不按场景、按规则各配一个算法。
 *
 * 纪律（与 routes_curve2_vlm.js 一致）：
 *   · 模型返回的每个字都当不可信输入，进 DOM 前全部转义；
 *   · 原图只在浏览器本地预览，发给服务端的是缩小后的 JPEG，服务端不落库；
 *   · 失败就显示失败。没有"兜底的假结果"——宁可卡片上写着不可用，也不编一条判定；
 *   · 403 在本接口里表示"演示口令不对"，不是"需要登录"，所以不走页面公共的 api()
 *     （它会把 403 统一改写成登录提示）；
 *   · 示例画面是页面上现画的示意图，落款写着"示意图，非实拍"。它只用来证明链路和模型在看图，
 *     证明不了看得准——那要靠真实照片。
 */
(function () {
  'use strict';
  var FORCE = /[?&]vlm=1(&|$)/.test(location.search);   // 调试：未配置视觉模型时也渲染（只能看到「未接入」提示）
  var CODE_KEY = 'cvv_code';
  var S = { scenes: [], classic: [], custom: null, scene: '', rule: '', img: '', locked: false, configured: false, busy: false, demo: false, last: null,
            model: '', ran: {}, packs: {}, sample: '', log: {}, storeTouched: false };

  // 四条优势：文案只说"传统要怎么做 / 这里怎么做"，不说传统"做不了"——区域 + 目标类的组合能近似不少条
  var FOUR = [
    { n: '①', key: 'tail',  title: '长尾规则，零成本上线', what: '传统算法：采集样本、标注、训练、逐路下发。这里：换一条规矩只改一句话。', btn: '看这一条：换个场景' },
    { n: '②', key: 'layer', title: '看得懂关系，不只认目标', what: '结构化给出"有纸箱、有消火栓"；这里给出"纸箱挡在消火栓前面"。', btn: '看这一条：判一张画面' },
    { n: '③', key: 'why',   title: '结论带依据，直接能处置', what: '不只报"异常"，还说明为什么、建议怎么处理，并能一键进整改闭环。', btn: '看这一条：生成并闭环' },
    { n: '④', key: 'one',   title: '一个模型，跑所有场景', what: '门店、后厨、工厂、仓库，不按场景、按规则各配一个算法。', btn: '看这一条：换场景再判' }
  ];

  // 分工：专用算法负责不漏，这一层负责看懂。位置摆错了，观众会拿它和摄像机比速度、比价格。
  var PIPE = [
    ['摄像机端侧算法', '全天候 · 毫秒级 · 管得住"有没有"'],
    ['报警截图', '只在报警时取一张'],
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
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  // 本接口的状态码有业务含义（403 口令 / 429 限额 / 503 未配置），响应体一律读出来交给 errHtml
  function call(path, body) {
    var opt = { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' } };
    if (body) opt.body = JSON.stringify(body);
    return fetch(path, opt).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) { return j && typeof j === 'object' ? j : {}; });
    });
  }
  function msg(t) { var m = $('cvvMsg'); if (m) m.textContent = t || ''; }
  function demoMsg(t) { var m = $('cvvDemoMsg'); if (m) m.textContent = t || ''; }
  function code() { var el = $('cvvCode'); return el ? el.value : (sessionStorage.getItem(CODE_KEY) || ''); }
  function sceneRules() { var sc = sceneOf(S.scene); return sc ? sc.rules : []; }
  function sceneOf(code) { for (var i = 0; i < S.scenes.length; i++) if (S.scenes[i].code === code) return S.scenes[i]; return null; }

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

  function tpl(s) {
    var tag = s.configured
      ? '<span class="pill ok">现场可试 · 实时推理</span>'
      : '<span class="pill warn">未接入</span>';
    return '' +
      '<h3>AI 视觉复核员 ' + tag + '</h3>' +
      '<div class="hint">它比专用算法强在哪？四条，每条都能当场试：</div>' +
      '<div class="cvv-four">' + FOUR.map(function (f) {
        return '<div class="cvv-tile" data-tile="' + f.key + '"><div class="cvv-tn">' + f.n + '</div><b>' + esc(f.title) + '</b>' +
          '<p>' + esc(f.what) + '</p>' +
          '<button type="button" class="ghost" data-try="' + f.key + '">' + esc(f.btn) + '</button></div>';
      }).join('') + '</div>' +
      '<div class="cvv-demobar"><button type="button" class="btn2" id="cvvDemo">一键演示四处优势</button>' +
        '<span class="hint" id="cvvDemoMsg">按 ① → ④ 的顺序跑一遍，约 10 秒，调用 2 次视觉模型。</span></div>' +
      '<div id="cvvLog"></div>' +
      '<div class="cvv-pipe">' + PIPE.map(function (p) {
        return '<div class="cvv-step' + (p[0] === '视觉复核员' ? ' hot' : '') + '"><b>' + esc(p[0]) + '</b><span>' + esc(p[1]) + '</span></div>';
      }).join('<i>→</i>') + '</div>' +

      '<div class="cvv-main">' +
      '<div class="cvv-col">' +
      '<div class="cvv-sec" id="cvvSec1"><b>① 长尾规则，零成本上线</b>' +
        '<span class="hint">下面每条规则都没有为它采集样本、训练算法或下发配置。</span></div>' +
      '<label>场景（换场景 = 第④条）</label><div id="cvvScenes" class="cvv-chips"></div>' +
      '<div id="cvvRules"></div>' +
      '<label>现场出题：写一句你的摄像机做不了的规则（2–60 字）</label>' +
        '<input id="cvvCustom" maxlength="60" placeholder="如：纸箱挡住了消火栓 / 有人坐在安全出口 / 货架上的商品倒放了" style="width:100%">' +
      '<div class="cvv-vs" id="cvvVs"></div>' +
      '<details class="cvv-classic"><summary>对照组：专用算法已经做得很好的规则（安全帽、烟火、闯入…）</summary>' +
        '<div class="hint">这些交给摄像机端侧算法——全天候、毫秒级、不按次付费。视觉模型在这里不比它强，只做"报警后看一眼"。</div>' +
        '<div id="cvvClassic" class="cvv-chips" style="margin-top:6px"></div></details>' +
      '</div>' +

      '<div class="cvv-col">' +
        '<div class="cvv-stat" id="cvvStat"></div>' +
        '<div class="cvv-grid">' +
          '<div><label>画面 <span id="cvvSampleTag" class="pill warn" style="display:none">示意图，非实拍</span></label>' +
            '<div class="cvv-drop" id="cvvDrop" tabindex="0" role="button" aria-label="选择或粘贴一张现场画面">' +
              '<div id="cvvDropHint" class="hint">点击选图 · 拖入 · 粘贴截图<br>手机打开本页可直接拍照</div>' +
              '<img id="cvvImg" alt="待复核的现场画面" style="display:none"></div>' +
            '<div class="row" style="margin-top:8px;flex-wrap:wrap;align-items:center">' +
              '<button type="button" class="ghost" id="cvvCam">拍照</button> ' +
              '<button type="button" class="ghost" id="cvvPick">选图</button> ' +
              '<button type="button" class="btn2" id="cvvRun" disabled>让 AI 复核</button></div>' +
            '<div style="margin-top:6px"><label>事件落到哪家店</label><input id="cvvStore" class="mono"></div>' +
            '<div class="hint" id="cvvMsg" style="margin-top:4px"></div>' +
            (s.locked ? '<div class="row" style="margin-top:4px"><div style="flex:0 0 200px"><label>演示口令</label>' +
              '<input id="cvvCode" type="password" autocomplete="off" placeholder="由演示方提供"></div></div>' : '') +
            '<input type="file" id="cvvFileCam" accept="image/*" capture="environment" style="display:none">' +
            '<input type="file" id="cvvFilePick" accept="image/*" style="display:none">' +
          '</div>' +
          '<div><label>判定</label><div id="cvvOut" class="hint"></div></div>' +
        '</div>' +
      '</div>' +
      '</div>' +
      '<div class="hint" style="margin-top:10px">演示阶段判定走云端视觉模型（替身），画面会发给模型服务商；真机阶段同一接口落到<b>主机端侧推理，原片不出场地</b>。' +
      '画面只在你的浏览器里预览，服务器不保存原图；置信度不足自动判「不确定」转人工。</div>';
  }

  function css() {
    var st = document.createElement('style');
    st.textContent =
      '.cvv-four{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin:8px 0}' +
      '@media(max-width:1100px){.cvv-four{grid-template-columns:repeat(2,minmax(0,1fr))}}' +
      '@media(max-width:620px){.cvv-four{grid-template-columns:1fr}}' +
      '.cvv-tile{position:relative;border:1px solid #2a2e3a;border-radius:10px;padding:9px 10px 8px 40px;font-size:12.5px;line-height:1.55;background:#12141a;transition:border-color .25s,box-shadow .25s}' +
      '.cvv-tile b{display:block;color:#e6e8ee;font-size:13.5px}' +
      '.cvv-tile p{margin:3px 0 7px;color:#9aa0ad}' +
      '.cvv-tile .ghost{font-size:12px;padding:3px 9px}' +
      '.cvv-tn{position:absolute;left:10px;top:9px;font-size:18px;color:#c4b5fd}' +
      '.cvv-tile.on{border-color:#8b5cf6;background:#1b1630;box-shadow:0 0 0 2px rgba(139,92,246,.45)}' +
      '.cvv-tile.done{border-color:rgba(52,211,153,.5)}' +
      '.cvv-tile.done::after{content:"已演示 ✓";position:absolute;right:10px;top:9px;font-size:11px;color:#34d399}' +
      '.cvv-demobar{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:2px 0 10px}' +
'.cvv-log{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin:-4px 0 10px}' +
'@media(max-width:1100px){.cvv-log{grid-template-columns:repeat(2,minmax(0,1fr))}}' +
'@media(max-width:620px){.cvv-log{grid-template-columns:1fr}}' +
'.cvv-log:empty{display:none}.cvv-log>div{border-left:2px solid #8b5cf6;padding:4px 9px;font-size:12.5px;line-height:1.6;background:#14101f;border-radius:0 8px 8px 0}' +
'.cvv-log b{color:#c4b5fd;margin-right:4px}' +
      '.cvv-pipe{display:flex;flex-wrap:wrap;align-items:stretch;gap:6px;margin:4px 0 12px}' +
      '.cvv-step{flex:1 1 140px;border:1px solid #2a2e3a;border-radius:8px;padding:5px 10px;font-size:12px;line-height:1.5;background:#12141a}' +
      '.cvv-step b{display:block;color:#e6e8ee}.cvv-step span{color:#9aa0ad}' +
      '.cvv-step.hot{border-color:#8b5cf6;background:#1b1630}' +
      '.cvv-pipe i{align-self:center;color:#8b5cf6;font-style:normal}' +
      '.cvv-main{display:grid;grid-template-columns:minmax(0,5fr) minmax(0,7fr);gap:16px}' +
      '@media(max-width:860px){.cvv-main{grid-template-columns:1fr}}' +
      '.cvv-col{min-width:0}' +
      '.cvv-grid{display:grid;grid-template-columns:minmax(0,5fr) minmax(0,6fr);gap:12px;margin-top:8px}' +
      '@media(max-width:1250px){.cvv-grid{grid-template-columns:1fr}}' +
      '.cvv-drop{position:relative;border:1px dashed #3b3f4d;border-radius:10px;min-height:110px;display:flex;align-items:center;justify-content:center;cursor:pointer;background:#0f1118;overflow:hidden;text-align:center;padding:8px;color:#9aa0ad;font-size:12.5px}' +
      '.cvv-drop.on{border-color:#8b5cf6}' +
      '.cvv-drop img{max-width:100%;max-height:170px;border-radius:6px;display:block}' +
      '.cvv-chips{display:flex;flex-wrap:wrap;gap:6px;margin:4px 0 8px}' +
      '.cvv-chip{display:inline-block;padding:5px 11px;border:1px solid #2a2e3a;border-radius:999px;background:#12141a;color:#c6cad4;font:12px/1.6 inherit;cursor:pointer}' +
      '.cvv-chip.on{border-color:#8b5cf6;color:#fff;background:#1b1630}' +
      '.cvv-chip.done::after{content:" ✓";color:#34d399}' +
      '.cvv-row{margin-top:5px;font-size:13px;line-height:1.7}' +
      '.cvv-k{display:inline-block;min-width:60px;color:#9aa0ad;font-size:12px;margin-right:6px}' +
      '.cvv-stat{display:flex;flex-wrap:wrap;gap:6px}' +
      '.cvv-num{flex:1 1 90px;border:1px solid #2a2e3a;border-radius:8px;padding:4px 9px;background:#0f1118}' +
      '.cvv-num b{display:block;font-size:18px;line-height:1.2;color:#c4b5fd}' +
      '.cvv-num span{font-size:11.5px;color:#9aa0ad}' +
      '.cvv-sec{font-size:13px}.cvv-sec span{display:block;margin:2px 0 8px}' +
      '.cvv-sec.flash{animation:cvvflash 1.2s ease}' +
      '.cvv-stat.flash{animation:cvvflash 1.2s ease}' +
      '.cvv-layers.flash{animation:cvvflash 1.2s ease}' +
      '#cvvSec3.flash{animation:cvvflash 1.2s ease}' +
      '@keyframes cvvflash{0%,60%{background:#1b1630;box-shadow:0 0 0 6px #1b1630;border-radius:8px}100%{background:transparent}}' +
      '.cvv-vs{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px;font-size:12.5px;line-height:1.6}' +
      '@media(max-width:620px){.cvv-vs{grid-template-columns:1fr}}' +
      '.cvv-vs>div{border:1px solid #2a2e3a;border-radius:8px;padding:6px 10px}' +
      '.cvv-vs b{display:block;font-size:12px;margin-bottom:2px}' +
      '.cvv-vs .old b{color:#9aa0ad}.cvv-vs .new{border-color:#8b5cf6;background:#1b1630}.cvv-vs .new b{color:#c4b5fd}' +
      '.cvv-classic{margin-top:10px;font-size:13px}.cvv-classic summary{cursor:pointer;color:#c6cad4}' +
      '.cvv-layers{display:grid;grid-template-columns:1fr;gap:8px;margin-top:8px}' +
      '.cvv-layer{border:1px solid #2a2e3a;border-radius:8px;padding:7px 10px;font-size:12.5px;line-height:1.6}' +
      '.cvv-layer b{display:block;font-size:12.5px;color:#9aa0ad;margin-bottom:3px}' +
      '.cvv-layer.new{border-color:#8b5cf6;background:#1b1630}.cvv-layer.new b{color:#c4b5fd}' +
      '.cvv-empty{border:1px dashed #2a2e3a;border-radius:8px;padding:8px 10px;font-size:12.5px;line-height:1.7;color:#9aa0ad;margin-top:8px}' +
      '.cvv-empty b{color:#c6cad4}';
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
    // 工作台②的门店默认跟随 ① 看板第 1 名：页面要稍后才拿到排名，所以留一个跟随入口；用户手动改过就不跟
    window.__cvvFollow = function (name) { if (!S.storeTouched && store) store.value = name; };
    refresh(); drawStat();
    $('cvvScenes').addEventListener('click', function (e) { pick(e, 'data-scene', function (v) { S.scene = v; S.rule = 'custom'; }); });
    $('cvvRules').addEventListener('click', function (e) { pick(e, 'data-rule', function (v) { S.rule = v; }); });
    $('cvvClassic').addEventListener('click', function (e) { pick(e, 'data-classic', function (v) { S.rule = v; }); });
    card.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('[data-try]') : null;
      if (!b || S.busy || S.demo) return;
      tryOne(b.getAttribute('data-try'));
    });
    $('cvvDemo').addEventListener('click', function () { if (!S.busy && !S.demo) demo(); });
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
      el.addEventListener('input', function () { if (id === 'cvvStore') S.storeTouched = true; if (id === 'cvvCustom') { S.rule = 'custom'; refresh(); } else sync(); });
      el.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !$('cvvRun').disabled) run(); });
    });
    $('cvvRun').addEventListener('click', run);
    if (!S.configured) {
      $('cvvOut').innerHTML = '<span class="pill warn">视觉模型未接入</span> 当前环境没有配置视觉模型（<code>VLM_MODEL</code>）。' +
        '配置前这张卡不会对访客显示；现在只是用 <code>?vlm=1</code> 预览它的位置。';
      return;
    }
    drawEmpty();
    sync();
  }

  // 判定前就把 ②③ 的位置摆出来：观众不用先点一下才知道这张卡还有这两条
  function drawEmpty() {
    $('cvvOut').innerHTML =
      '<div class="cvv-layers">' +
        '<div class="cvv-layer"><b>② 标签层 · 画面里有什么</b><span class="hint">判定后，这里列出画面里的目标和属性——传统结构化输出的就是这一层。</span></div>' +
        '<div class="cvv-layer new"><b>② 规则层 · 它们之间是什么关系</b><span class="hint">判定后，这里写出目标之间的关系或状态，以及是否违规的结论和置信度。</span></div>' +
      '</div>' +
      '<div class="cvv-empty"><b>③ 结论带依据，直接能处置</b><br>违规时这里给出依据和处置建议，并可一键写进整改闭环；未见违规、不确定时不生成事件。</div>';
  }

  // 场景 / 规则 chip 的统一点击处理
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
      return chip('cvv-chip' + (sc.code === S.scene ? ' on' : '') + (S.packs[sc.code] ? ' done' : ''), 'data-scene="' + esc(sc.code) + '"', sc.name);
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

  function currentRule() {
    var i, list = sceneRules();
    for (i = 0; i < list.length; i++) if (list[i].id === S.rule) return list[i];
    for (i = 0; i < S.classic.length; i++) if (S.classic[i].id === S.rule) return S.classic[i];
    return null;
  }

  // ① 的核心：同一条规则，传统算法要怎么配 vs 这里要做什么。只陈述配置工作量，不说传统"做不了"。
  function drawVs() {
    var el = $('cvvVs'); if (!el) return;
    var r = currentRule(), old, now, isClassic = !!(r && !r.tail);
    if (!r) old = '采集现场样本 → 标注 → 训练或配置算法 → 逐路下发 → 验收。每加一条规则、每换一家店走一遍。';
    else if (r.tail) old = r.tail + '。';
    else old = '这条专用算法已经覆盖，端侧全天候在跑，比视觉模型快、便宜、稳定——视觉模型只适合在它报警后复核一张截图。';
    // 对照组不能写"一句话立刻可判"——那是拿视觉模型的短处去碰专用算法的长处
    now = isClassic
      ? '不管这条规则的全天候值守，只看专用算法报警后送来的那一张截图：画面里确实发生了才放行成事件，看错了就拦下。'
      : '写一句话，立刻可判；改规矩只改这句话，不用重新训练或下发。代价：一张图要几秒、按次付费，所以只判报警截图，不跑全量视频。';
    el.innerHTML = '<div class="old"><b>传统智能（结构化）上线这条规则</b>' + esc(old) + '</div>' +
      '<div class="new"><b>视觉复核员</b>' + esc(now) + '</div>';
  }

  // ④ 的核心：一个模型跑了几条规则、跨了几个场景。只统计本会话真实判过的，不预先填数。
  function drawStat() {
    var el = $('cvvStat'); if (!el) return;
    var nr = keys(S.ran).length, np = keys(S.packs).length;
    el.innerHTML =
      '<div class="cvv-num"><b>1</b><span>个模型' + (S.model ? '（' + esc(S.model) + '）' : '') + '</span></div>' +
      '<div class="cvv-num"><b>' + np + '</b><span>个场景已判过 ④</span></div>' +
      '<div class="cvv-num"><b>' + nr + '</b><span>条规则已判过 ④</span></div>' +
      '<div class="cvv-num"><b>0</b><span>条规则做过训练或下发</span></div>';
  }

  // 演示记录：第④步的判定会盖掉第③步的闭环结果，所以每一步跑完就把真实结果留在这里
  function note(key, text) { S.log[key] = text; drawLog(); }
  function drawLog() {
    var el = $('cvvLog'); if (!el) return;
    el.innerHTML = FOUR.map(function (f) { return S.log[f.key] ? '<div><b>' + f.n + '</b>' + esc(S.log[f.key]) + '</div>' : ''; }).join('');
  }
  function tile(key, cls) {
    var c = $('cvvCard'); if (!c) return;
    var t = c.querySelector('[data-tile="' + key + '"]'); if (!t) return;
    if (cls === 'on') t.classList.add('on');
    else if (cls === 'done') { t.classList.remove('on'); t.classList.add('done'); }
    else if (cls === 'reset') { t.classList.remove('on'); t.classList.remove('done'); }
  }
  function flash(sel) { var el = sel.charAt(0) === '#' ? $(sel.slice(1)) : $('cvvCard').querySelector(sel); if (!el) return; el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); }

  function sync() {
    var b = $('cvvRun'); if (!b) return;
    b.disabled = S.busy || S.demo || !S.configured || !S.img || (S.locked && !code()) || (S.rule === 'custom' && val('cvvCustom').length < 2);
  }

  function setImage(uri, sample) {
    S.img = uri || ''; S.sample = uri ? (sample || '') : '';
    var img = $('cvvImg'), hint = $('cvvDropHint');
    if (S.img) { img.src = S.img; img.style.display = 'block'; hint.style.display = 'none'; $('cvvDrop').classList.add('on'); }
    else { img.removeAttribute('src'); img.style.display = 'none'; hint.style.display = ''; $('cvvDrop').classList.remove('on'); }
    var tag = $('cvvSampleTag'); if (tag) tag.style.display = S.sample ? '' : 'none';
    sync();
  }

  // ── 示例画面：页面上现画的示意图 ───────────────────────────────────────────
  // 为什么自己画：没有现成的真实照片，而四处优势要能一键跑通。画出来的图只保证"规则对应画面"，
  // 让观众看的是链路与判定逻辑；卡片上明确标着"示意图，非实拍"。
  // 两张图都对应后端的长尾规则：hydrant →「物品挡住消火栓或灭火器」（门店），climb →「登高作业下方无人扶梯」（工厂）。
  // 这两条是 2026-12-13 用真实模型实弹判对过的；换别的图配别的规则没有验过，不要往这里加。
  function sampleScene(name) {
    var c = document.createElement('canvas'); c.width = 640; c.height = 420; var g = c.getContext('2d');
    var R = function (x, y, w, h, col) { g.fillStyle = col; g.fillRect(x, y, w, h); };
    var E = function (x, y, rx, ry, col) { g.fillStyle = col; g.beginPath(); g.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2); g.fill(); };
    // 带轻微噪点的底色：纯色大块容易被模型当成"空白图"
    var noise = function (r, gg, b) { for (var y = 0; y < 420; y += 2) for (var x = 0; x < 640; x += 2) { var n = (x * 7 + y * 13) % 9; g.fillStyle = 'rgb(' + (r + n) + ',' + (gg + n) + ',' + (b + n) + ')'; g.fillRect(x, y, 2, 2); } };
    var person = function (cx, hy, body, hat) {
      R(cx - 40, hy + 50, 80, 125, body); R(cx - 16, hy + 32, 32, 22, '#d7a07d'); E(cx, hy, 26, 30, '#d7a07d');
      if (hat) { E(cx, hy - 20, 28, 15, '#facd00'); R(cx - 42, hy - 14, 84, 7, '#facd00'); } else { E(cx, hy - 16, 27, 18, '#2d201a'); }
    };
    if (name === 'hydrant') {
      // 第一版把消火栓画成没有字的红包、纸箱摆在侧面，模型的理由很充分："无法确认是消火栓""不是正前方遮挡"，
      // 判了不确定。所以这里把标识写出来，纸箱压在箱体正前方、挡住下半部分——示意图必须让规则一目了然。
      noise(205, 200, 190); R(0, 330, 640, 90, '#8a8884'); R(0, 330, 640, 4, '#6f6d69');
      R(60, 150, 130, 180, '#6e737d'); R(80, 170, 90, 110, '#4a5364');
      R(250, 110, 150, 220, '#c41515'); R(266, 126, 118, 188, '#f4efe4');
      g.fillStyle = '#c41515'; g.textAlign = 'center'; g.font = 'bold 36px "Microsoft YaHei", sans-serif'; g.fillText('消火栓', 325, 196);
      g.font = 'bold 20px "Microsoft YaHei", sans-serif'; g.fillText('火警 119', 325, 232);
      E(325, 268, 20, 20, '#c41515'); g.fillStyle = '#f4efe4'; g.font = 'bold 13px Arial'; g.fillText('119', 325, 273);
      // 纸箱：三只，全在箱体正前方，盖住箱体下半部分
      R(232, 262, 150, 88, '#b98a4f'); R(232, 262, 150, 10, '#d8b07a'); R(300, 262, 14, 88, '#d8b07a');
      R(372, 286, 112, 64, '#a8793f'); R(372, 286, 112, 8, '#c99a5c');
      R(268, 216, 84, 50, '#c4955a'); R(268, 216, 84, 7, '#e0b888');
      R(232, 344, 252, 8, 'rgba(0,0,0,.18)');
    } else if (name === 'climb') {
      noise(175, 180, 190); R(0, 372, 640, 48, '#5f5c5a');
      for (var k = 0; k < 6; k++) R(300, 150 + k * 38, 60, 8, '#be965a');
      R(296, 140, 8, 238, '#c8a064'); R(356, 140, 8, 238, '#c8a064'); R(430, 120, 130, 60, '#e1e4eb');
      var cx = 330, hy = 70;
      person(cx, hy, '#e6781e', true);
      R(cx - 95, hy + 50, 35, 12, '#e6781e'); R(cx + 60, hy + 10, 35, 12, '#e6781e');   // 两条手臂：一手扶梯、一手伸向墙面
    }
    return c.toDataURL('image/jpeg', 0.9);
  }
  function useSample(name) { setImage(sampleScene(name), name); }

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

  // 一次判定。返回 Promise<响应>，不抛错；演示与按钮都用它
  function judge() {
    return call('/api/curve2/vlm/review', { rule: S.rule, custom: val('cvvCustom'), scene: S.scene, store: val('cvvStore'), image: S.img, code: code() })
      .then(function (r) { show(r); return r; }, function () {
        var out = $('cvvOut'); out.className = 'hint';
        out.innerHTML = '<span class="pill bad">请求失败</span> 网络或服务异常，本次没有判定结果。';
        return { ok: false };
      });
  }

  function run(fromDemo) {
    if (S.busy || (S.demo && !fromDemo) || !S.configured || !S.img) return Promise.resolve({ ok: false });
    S.busy = true; sync(); msg('');
    var out = $('cvvOut');
    out.className = 'hint';
    out.innerHTML = '<span class="pill info">复核中…</span> 正在把这一张画面送给视觉模型判定，通常 2–5 秒';
    return judge().then(function (r) { S.busy = false; sync(); return r; });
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
    h += '<div class="cvv-layers" id="cvvSec2">' +
      '<div class="cvv-layer"><b>② 标签层 · 画面里有什么</b>' + (facts || '<span class="hint">模型没有给出目标清单</span>') +
        '<div class="hint" style="margin-top:4px">传统结构化输出的就是这一层：目标和属性。光有这些，得不出下面那条判定。</div></div>' +
      '<div class="cvv-layer new"><b>② 规则层 · 它们之间是什么关系</b>' +
        esc(r.evidence || '模型没有给出依据') + '<div class="hint" style="margin-top:4px">' + esc(r.observed) + '</div></div>' +
      '</div>';

    // ③ 带解释的结论：处置建议可以带进整改闭环
    h += '<div id="cvvSec3">';
    if (r.verdict === 'violation') h += row('③ 处置建议', r.suggestion || '按整改清单处理并在 App 内确认');
    if (r.tags && r.tags.length) {
      h += '<div class="cvv-row"><span class="cvv-k">检索标签</span>' + r.tags.map(function (t) {
        return '<span class="pill info" style="margin-right:4px">' + esc(t) + '</span>';
      }).join('') + '</div>';
    }
    h += '<div class="hint" style="margin-top:6px">规则：' + esc(r.rule && r.rule.question) + '（' + esc(r.scene && r.scene.name) + '）<br>' +
      (Number(r.ms) / 1000).toFixed(1) + ' 秒' + (r.attempts > 1 ? ' · 重试 1 次' : '') + ' · 这条规则没有做任何训练 · ' + (S.sample ? '示意图，非实拍' : '原图未留存') + '</div>';
    if (r.event || r.ledger) h += chain(r);
    else if (r.verdict === 'pass') h += '<div class="cvv-row"><span class="cvv-k">③</span>没有生成事件，店主不会被打扰。</div>';
    h += '</div>';
    out.className = ''; out.innerHTML = h;
    var b = $('cvvChain'); if (b) b.addEventListener('click', showInLedgers);
    var fx = $('cvvFix'); if (fx) fx.addEventListener('click', function () { fix(); });
  }

  function chain(r) {
    var ev = r.event
      ? '事件 <b>#' + esc(r.event.id) + '</b> 已写入事件库（' + esc(r.event.event_type) + ' · 有效）'
      : '事件库：未写入' + (r.event_error ? '（入库失败：' + esc(r.event_error) + '）' : '');
    var lg = r.ledger ? '台账已记 1 笔' : '台账未记' + (r.ledger_error ? '（' + esc(r.ledger_error) + '）' : '');
    // 一次判定只影响验收里的「有效事件率」这一项。不先说清，观众看到下方总结论是「未通过」，
    // 会误读成"AI 判对了却被打回"——其实是日报要连续 7 日、整改要闭环，新店第一天本来就没有。
    return '<div style="margin-top:8px;border-left:2px solid #8b5cf6;padding:6px 10px;background:#14101f;border-radius:0 8px 8px 0">' +
      '<b>③ ' + ev + '</b><br><span class="hint">' + lg + '。</span>' +
      (r.event ? '<br><span class="hint">处置建议可以一键写进整改闭环；闭环后才计入整改闭环率。</span>' +
        '<br><button type="button" class="ghost" id="cvvFix" style="margin-top:6px">按这条建议闭环处置</button>' +
        ' <button type="button" class="ghost" id="cvvChain" style="margin-top:6px">到下方事件库里看 →</button>' +
        '<div class="hint" id="cvvFixMsg" style="margin-top:4px"></div>' : '') +
      '</div>';
  }

  // ③ 的落点：用模型给的处置建议走页面自己的整改闭环接口（/api/smb-event/resolve），不是另记一笔账
  function fix() {
    var r = S.last; if (!r || !r.event) return Promise.resolve(false);
    var btn = $('cvvFix'); if (btn) btn.disabled = true;
    var fm = $('cvvFixMsg'); if (fm) fm.textContent = '正在闭环处置事件 #' + r.event.id + '…';
    return call('/api/smb-event/resolve', { customer: val('cvvStore'), event_id: r.event.id, note: 'AI 复核建议：' + (r.suggestion || '按整改清单处理并在 App 内确认') })
      .then(function (j) {
        var ok = !!(j && j.ok);
        if (fm) fm.textContent = ok
          ? '事件 #' + r.event.id + ' 已闭环，处置记录里写的就是模型给的这条建议。'
          : '闭环失败：' + ((j && (j.reason || j.error)) || '未知原因');
        if (btn) { if (ok) btn.style.display = 'none'; else btn.disabled = false; }
        msg('');
        if (typeof window.loadEvents === 'function') { try { window.loadEvents(); } catch (e) { /* 事件表刷不出来不影响闭环本身 */ } }
        return ok;
      }, function () {
        if (fm) fm.textContent = '闭环请求失败，事件仍是待处理。';
        if (btn) btn.disabled = false;
        return false;
      });
  }

  // ── 四条优势的演示 ─────────────────────────────────────────────────────────
  function selectScene(code) { S.scene = code; refresh(); }
  function selectRule(id) { S.rule = id; refresh(); }

  // 每一步返回 Promise<boolean>：成功才往下走。失败就停在原地，卡片上显示的是真实错误。
  var STEPS = {
    // ① 换个场景，长尾规则整组换掉——没有采集、训练、下发任何东西
    tail: function () {
      selectScene('store_basic'); selectRule('hydrant');
      flash('#cvvSec1');
      note('tail', '切到「门店」：这个场景的 ' + sceneRules().length + ' 条长尾规则直接可判，没有采集、训练、下发任何东西。');
      return wait(900).then(function () { return true; });
    },
    // ② 判一张图：标签层 + 规则层同时出来
    layer: function () {
      if (!S.img || S.sample !== 'hydrant') useSample('hydrant');
      if (S.rule !== 'hydrant') selectRule('hydrant');
      return run(true).then(function (r) {
        if (r && r.ok) {
          flash('#cvvSec2');
          note('layer', '标签层只列出画面里有哪 ' + ((r.facts || []).length || 0) + ' 样东西；规则层说：' + (r.evidence || '（模型未给出依据）'));
        }
        return !!(r && r.ok);
      });
    },
    // ③ 处置建议写进整改闭环
    why: function () {
      var p = (S.last && S.last.ok && S.last.verdict === 'violation' && S.last.event) ? Promise.resolve(S.last) : STEPS.layer();
      return p.then(function (r) {
        if (!r || !r.ok || r.verdict !== 'violation') { demoMsg('③ 这张画面没有判成违规，没有事件可闭环——换一张违规的画面试。'); return false; }
        flash('#cvvSec3');
        return fix().then(function (ok) { if (ok) note('why', '事件 #' + r.event.id + ' 已闭环，处置记录写的是：' + (r.suggestion || '')); return ok; });
      });
    },
    // ④ 同一个模型换到工厂，再判一条完全不同的规则：顶部计数变成 2 个场景、2 条规则
    one: function () {
      selectScene('factory_safety'); selectRule('climb'); useSample('climb');
      drawStat(); flash('#cvvStat');
      return run(true).then(function (r) {
        if (r && r.ok) {
          flash('#cvvStat');
          note('one', '同一个模型切到「工厂」判「登高作业下方无人扶梯」：' + (r.verdict === 'violation' ? '违规' : r.verdict === 'pass' ? '未见违规' : '不确定') + '。累计 ' + keys(S.packs).length + ' 个场景、' + keys(S.ran).length + ' 条规则。');
        }
        return !!(r && r.ok);
      });
    }
  };

  function tryOne(key) {
    var f = FOUR.filter(function (x) { return x.key === key; })[0]; if (!f) return;
    S.demo = true; sync(); tile(key, 'on'); demoMsg('正在演示 ' + f.n + ' ' + f.title + '…');
    STEPS[key]().then(function (ok) {
      tile(key, ok ? 'done' : 'reset');
      demoMsg(ok ? f.n + ' 演示完成。' : f.n + ' 这一步没有跑通，右侧显示的是真实返回。');
    }).then(function () { S.demo = false; sync(); });
  }

  function demo() {
    S.demo = true; sync();
    FOUR.forEach(function (f) { tile(f.key, 'reset'); });
    S.log = {}; drawLog();
    $('cvvCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
    var seq = FOUR.slice();
    var step = function () {
      var f = seq.shift();
      if (!f) { demoMsg('四条都跑完了，每条的真实结果见下方四格。全程只有 1 个模型，没有训练任何规则。'); return Promise.resolve(); }
      tile(f.key, 'on'); demoMsg('正在演示 ' + f.n + ' ' + f.title + '…');
      return STEPS[f.key]().then(function (ok) {
        if (!ok) { tile(f.key, 'reset'); demoMsg('停在 ' + f.n + '：这一步没有跑通，右侧显示的是真实返回，后面的步骤没有继续。'); return; }
        tile(f.key, 'done');
        return wait(500).then(step);
      });
    };
    step().then(function () { S.demo = false; sync(); });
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
