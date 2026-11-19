/**
 * daily-quest.js —— 今日三连 · 跨工具任务链（2026-11-20 体验优化轮③）
 * ---------------------------------------------------------------------
 * 目标：把「单点可玩」串成「每日清单」——塔罗抽牌 / 每日星签 / AI 写作各玩
 * 一次点亮今日徽章，3/3 发当日称号。粘性从单页回访升级为跨页动线。
 *
 * 机制：
 *   - 状态：localStorage key 按日期（al_quest_YYYY-MM-DD），自然过期，无服务端依赖；
 *   - 完成上报：各工具在完成时机调 window.__questDone('<id>')（tarot/starcal/writing），
 *     首次点亮才计（重复玩同一件不刷进度）；
 *   - 埋点：quest_progress（每件首亮）/ quest_complete（3/3）→ app_event 意图画像；
 *   - 页面挂载：<div id="dailyQuest"></div> 容器 + 本脚本；容器缺失时自动落到
 *     星门（.pnx）之前，再退回 body 尾部。
 * 边界：纯本地状态、不发请求、不改工具主流程——组件缺失/报错时工具照常可用。
 */
(function (window, document) {
  'use strict';
  var VER = '1.0.0';
  var QUESTS = [
    { id: 'tarot',   emoji: '🔮', name: '塔罗抽牌', act: '抽一张今日牌' },
    { id: 'starcal', emoji: '☾',  name: '每日星签', act: '撕开今日签' },
    { id: 'writing', emoji: '✎',  name: 'AI 写作',  act: '生成一篇' }
  ];
  var TITLES = ['开运先锋', '牌运之王', '星象先知', '妙笔星人', '锦鲤本鲤', '三连之星'];
  var STYLE_ID = 'daily-quest-style';

  function today() {
    var d = new Date(), p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }
  function key() { return 'al_quest_' + today(); }
  function state() {
    try { return JSON.parse(localStorage.getItem(key()) || '{}') || {}; }
    catch (e) { return {}; }
  }
  function save(s) { try { localStorage.setItem(key(), JSON.stringify(s)); } catch (e) {} }
  function track(ev, props) {
    try { if (window.alTrack) window.alTrack(ev, Object.assign({ via: 'daily-quest', ver: VER }, props || {})); } catch (e) {}
  }

  /** 完成上报（工具页调用）：首次点亮才计数/发埋点 */
  function questDone(id) {
    var q = null;
    for (var i = 0; i < QUESTS.length; i++) if (QUESTS[i].id === id) q = QUESTS[i];
    if (!q) return;
    var s = state();
    if (s[id]) { render(); return; }          // 已点亮：不重复计
    s[id] = 1; s.at = Date.now(); save(s);
    var n = doneCount(s);
    track('quest_progress', { quest: id, n: n });
    render();
  }

  function doneCount(s) {
    var n = 0;
    for (var i = 0; i < QUESTS.length; i++) if (s[QUESTS[i].id]) n++;
    return n;
  }

  function render() {
    var el = document.getElementById('dailyQuest');
    if (!el) {
      // 容器缺失：星门前，再退 body 尾部
      var anchor = document.querySelector('.pnx') || document.querySelector('.al-ad');
      el = document.createElement('div');
      el.id = 'dailyQuest';
      if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(el, anchor);
      else if (document.body) document.body.appendChild(el);
      else return;
    }
    var s = state();
    var n = doneCount(s);
    var cells = QUESTS.map(function (q) {
      var on = !!s[q.id];
      return '<span class="dq-c' + (on ? ' on' : '') + '" title="' + q.name + (on ? ' · 已点亮' : '') + '">' + q.emoji + '</span>';
    }).join('<span class="dq-a">→</span>');
    var tip;
    if (n === 3) {
      var seed = 0, dstr = today();
      for (var i = 0; i < dstr.length; i++) seed = (seed * 31 + dstr.charCodeAt(i)) >>> 0;
      tip = '🏆 今日三连达成 · 你是「' + TITLES[seed % TITLES.length] + '」——明天再来集一枚新称号';
    } else if (n > 0) {
      var next = null;
      for (var j = 0; j < QUESTS.length; j++) if (!s[QUESTS[j].id]) { next = QUESTS[j]; break; }
      tip = '进度 ' + n + '/3 · 还差 ' + next.emoji + ' ' + next.act;
    } else {
      tip = '塔罗 · 星签 · 写作各玩一遍，点亮今日称号';
    }
    if (!document.getElementById(STYLE_ID)) {
      var st = document.createElement('style');
      st.id = STYLE_ID;
      st.textContent =
        '.dq{max-width:720px;margin:22px auto 0;padding:0 4px;font:15px/1.6 "Montserrat",-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;text-align:center}' +
        '.dq-t{font-size:12px;letter-spacing:.14em;color:#9aa0ad;margin-bottom:10px}' +
        '.dq-row{display:flex;align-items:center;justify-content:center;gap:8px}' +
        '.dq-c{display:inline-flex;align-items:center;justify-content:center;width:44px;height:44px;border-radius:50%;font-size:19px;' +
        'border:1px solid rgba(154,143,184,.4);color:#9aa0ad;background:#13151c;transition:.2s}' +
        '.dq-c.on{border-color:rgba(243,217,139,.7);background:linear-gradient(135deg,#f3d98b,#a78bfa);color:#241a05;font-weight:700;' +
        'box-shadow:0 0 14px rgba(243,217,139,.35)}' +
        '.dq-a{color:#5a5470;font-size:13px}' +
        '.dq-s{font-size:13px;color:#c4b5fd;margin-top:8px}' +
        '.dq-s.all{color:#f3d98b;font-weight:700}';
      document.head.appendChild(st);
    }
    el.className = 'dq';
    el.innerHTML = '<div class="dq-t">— 今日三连 —</div><div class="dq-row">' + cells + '</div>' +
      '<div class="dq-s' + (n === 3 ? ' all' : '') + '">' + tip + '</div>';
    // 3/3 首次达成：响一次完成埋点（celebrated 标记防重复）
    if (n === 3 && !s.celebrated) {
      s.celebrated = 1; save(s);
      track('quest_complete', { tool: location.pathname });
    }
  }

  // 暴露：工具页完成回调 + 状态查询（调试）
  window.__questDone = questDone;
  window.__questState = state;

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', render);
  else render();
})(window, document);
