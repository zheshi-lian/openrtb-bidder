/* domainnav.js —— 账户 / 报表 域「统一目录」（单一事实源，终结碎片化）
 *
 * 设计原则（第一性原理）：
 *   ① 一个域的目录 = 完整入口集合，必须在【父页与所有子页】一致呈现，
 *      否则进入子页就"被裁掉部分目录"（这就是此前争议申诉页只显示 4 项的根因）。
 *   ② 父页（adv-account / analytics）上的「分区」是页内切换/锚点；
 *      子页（dispute / csm / anti-fraud / bid-monitor / competitor-benchmark）上，
 *      这些分区降级为「指向父页锚点的链接」，域链接保持不变——格式完全统一。
 *   ③ 当前页高亮；角标（必填/建议/可选）始终展示，信息一致。
 *
 * 用法：页面 <body> 紧跟 #ctop 之后放 <div id="dirnav" class="panel" style="padding:10px 14px"></div>，
 *      </body> 前引入 <script src="/domainnav.js"></script>。本脚本自包含，不依赖 console_top.js。
 */
(function () {
  var DOMAIN = {
    account: {
      parent: '/adv-account.html',
      sections: [
        { id: 'sec-profile',     label: '账户信息',   level: 'req', tip: '开户资料，建议补全' },
        { id: 'sec-billing',     label: '计费与支付', level: 'req', tip: '投放必填：账户余额为 0 不会参拍' },
        { id: 'sec-team',        label: '团队与权限', level: 'opt', tip: '可选：邀请成员、分配角色' },
        { id: 'sec-keys',        label: 'API 密钥',   level: 'opt', tip: '可选：Open API 对接用' },
        { id: 'sec-notif',       label: '通知偏好',   level: 'opt', tip: '可选：邮件 / 站内提醒' },
        { id: 'sec-attribution', label: '归因 & 事件', level: 'rec', tip: '效果投放（ROAS / oCPI）建议配置' },
        { id: 'sec-compliance',  label: '合规 & 隐私', level: 'rec', tip: 'App 类投放建议配置' }
      ],
      links: [
        { href: '/dispute.html',            label: '争议申诉' },
        { href: '/csm.html',                label: 'CSM 客户成功' },
        { href: '/anti-fraud.html',         label: '反作弊' }
      ]
    },
    report: {
      parent: '/analytics.html',
      // oneline：报表域的「投放监控」是纯锚点分区（不是页内切换），
      // 与三级子页「竞价监控 / 竞品对标」属于同一层入口 → 三颗 pill 渲染在同一排，
      // 不再拆成"分区一行 + 子页一行"（分两排会让人误以为投放监控比另外两个高一级）。
      oneline: true,
      sections: [
        { id: 'card-monitor', label: '投放监控', level: null, anchor: true }
      ],
      links: [
        { href: '/bid-monitor.html',           label: '竞价监控' },
        { href: '/competitor-benchmark.html',  label: '竞品对标' },
        // A 出海验证场 / C 交付引擎：不是投放主链路环节，而是"投放前验证 + 投放中交付保障"，
        // 与竞价监控、竞品对标同属报表域 → 下沉为三级（不再各占一个二级 tab）
        { href: '/launchpad.html',             label: '出海验证场' },
        { href: '/delivery-engine.html',       label: '交付引擎' }
      ]
    },
    // 开发者「应用与版位」域：此前三级目录由 console_top.js 以小 tab 挤在二级 tab 右侧，
    // 与二级目录贴得太近、层级看不出来 —— 统一走本文件的 pill，与账户域 / 报表域同款同排。
    units: {
      parent: '/ad_units.html',
      oneline: true,
      sections: [],
      links: [
        { href: '/ad_units.html',  label: '应用 / 广告单元' },
        { href: '/sdk-guide.html', label: 'SDK 接入' },
        { href: '/integrity.html', label: '集成自检' },
        { href: '/waterfall.html', label: 'Waterfall 配置' }
      ]
    },
    // 开发者「概览/报表」域：B 互推网络（变现收益换额度 + 流量互换）属于变现后的收益运营动作，
    // 归到本域三级，不再单独占一个二级 tab。
    pubreport: {
      parent: '/publisher_report.html',
      oneline: true,
      sections: [{ id: 'sec-overview', label: '收益报表', level: null, anchor: true }],
      links: [
        { href: '/publisher_report.html', label: '收益报表' },
        { href: '/growth-network.html',   label: '互推网络' }
      ]
    },
    // 开发者「审核/品牌安全」域：D 意图与隐私（授权式 OneID + 端侧标签 + 净室）本质是
    // 隐私合规与品牌安全的同一件事，归到本域三级；SMB 增长工作台属平台运营视图，已从开发者链路移除。
    review: {
      parent: '/pub-review.html',
      oneline: true,
      sections: [{ id: 'sec-review', label: '素材/广告审核', level: null, anchor: true }],
      links: [
        { href: '/pub-review.html',      label: '素材/广告审核' },
        { href: '/intent-privacy.html',  label: '意图与隐私' }
      ]
    }
  };
  var ACC = ['/adv-account.html', '/dispute.html', '/csm.html', '/anti-fraud.html'];
  var REP = ['/analytics.html', '/bid-monitor.html', '/competitor-benchmark.html', '/launchpad.html', '/delivery-engine.html'];
  var UNITS = ['/ad_units.html', '/sdk-guide.html', '/integrity.html', '/waterfall.html'];
  var PUBREP = ['/publisher_report.html', '/growth-network.html'];
  var REVIEW = ['/pub-review.html', '/intent-privacy.html'];
  var LEVEL = {
    req: { t: '必填', c: 'lv-req' },
    rec: { t: '建议', c: 'lv-rec' },
    opt: { t: '可选', c: 'lv-opt' }
  };

  function domainOf(p) {
    if (ACC.indexOf(p) >= 0) return 'account';
    if (REP.indexOf(p) >= 0) return 'report';
    if (UNITS.indexOf(p) >= 0) return 'units';
    if (PUBREP.indexOf(p) >= 0) return 'pubreport';
    if (REVIEW.indexOf(p) >= 0) return 'review';
    return null;
  }
  function badge(level) {
    if (!level || !LEVEL[level]) return '';
    return '<span class="dir-badge ' + LEVEL[level].c + '">' + LEVEL[level].t + '</span>';
  }
  function secMeta(d, id) {
    for (var i = 0; i < d.sections.length; i++) if (d.sections[i].id === id) return d.sections[i];
    return { id: id, label: id, level: null, tip: '' };
  }

  // ★ 全站三级目录【唯一构建器】—— 统一视觉与条目集合的唯一入口
  //   此前三套各自为政：父页靠 querySelectorAll('h3[id^="sec-"]') 从 DOM 收集（数量随页面结构漂移，
  //   一旦某分区被注释吞掉就少一条）、报表页一套、子页一套 → 条目数与形态都不一致。
  //   现在：条目集合【只由 DOMAIN 静态数据决定】，父页与所有子页渲染完全相同的一组 pill，一行横向排列。
  //   - 父页且分区在本页真实存在 → 页内切换按钮（button）；否则降级为父页锚点链接（a）
  //   - anchor:true 的分区（如报表域「投放监控」）恒为锚点链接，保持原来的滚动定位行为
  //   - 域链接：当前页高亮；统一不再追加 ↗ 箭头（此前三处各自硬编码 ' ↗'，是"格式不统一"的直观来源）
  function buildUnified(d, host, path, isParent) {
    var list = document.createElement('div'); list.className = 'dir-list';
    var secs = [];

    d.sections.forEach(function (s) {
      var wantToggle = isParent && !s.anchor;
      var h = wantToggle ? document.getElementById(s.id) : null;
      var panel = h && h.closest ? h.closest('.panel') : null;
      var el;
      if (panel) {
        el = document.createElement('button');
        el.type = 'button'; el.className = 'dir-pill'; el.setAttribute('data-sec', s.id);
        el.innerHTML = s.label + badge(s.level);
        // ★ 之前漏了点击处理：按钮只被创建却没绑定 activate()，导致点击分区无任何反应。
        //   用 window.__acctActivate（render 时挂载）做兜底，避免 rely on 函数提升的作用域歧义。
        el.addEventListener('click', function () {
          try { (window.__acctActivate || function () {})(s.id, true); } catch (e) {}
        });
      } else {
        el = document.createElement('a');
        el.className = 'dir-pill dir-link';
        el.href = (isParent && s.anchor) ? ('#' + s.id) : (d.parent + '#' + s.id);
        el.innerHTML = s.label + badge(s.level);
      }
      el.title = s.tip || s.label;
      list.appendChild(el);
      if (panel) secs.push({ id: s.id, panel: panel, meta: s, btn: el });
    });

    host.appendChild(list);

    // 三级子页入口：默认【单独成行】（账户域：二级分区一行，三级子页一行，层级靠换行区分）。
    // 报表域声明了 oneline：投放监控 / 竞价监控 / 竞品对标 是同一层入口，
    // 统一渲染在同一排、同款 pill —— 层级关系只由"当前页高亮"表达，不再靠换行制造假层级。
    if (d.links.length) {
      var row = d.oneline ? list : document.createElement('div');
      if (!d.oneline) row.className = 'dir-list dir-sub';
      d.links.forEach(function (l) {
        var a = document.createElement('a');
        a.className = 'dir-pill dir-link' + (l.href === path ? ' on' : '');
        a.href = l.href; a.textContent = l.label; a.title = '打开 ' + l.label;
        row.appendChild(a);
      });
      if (!d.oneline) host.appendChild(row);
    }

    // oneline 域在父页：分区 pill 是纯锚点链接，点击后按 hash 高亮，
    // 否则点了「投放监控」整排没有任何反馈（不知道自己点中了哪个）。
    if (d.oneline && isParent) {
      var anchors = [];
      d.sections.forEach(function (s, i) {
        var el = list.children[i];
        if (el && el.classList && el.classList.contains('dir-link')) anchors.push({ id: s.id, el: el });
      });
      var syncAnchor = function () {
        var cur = (location.hash || '').replace('#', '');
        anchors.forEach(function (a) { a.el.classList.toggle('on', a.id === cur); });
      };
      syncAnchor();
      window.addEventListener('hashchange', syncAnchor);
    }

    // 仅父页且存在可切换分区时，启用页内切换 + 锚点/hashchange
    if (isParent && secs.length) {
      var tip = document.createElement('div'); tip.className = 'dir-tip'; tip.id = 'dir-tip';
      tip.textContent = '账户设置为按需填写项（非投放流程）；流程见首页「上手引导」。';
      host.appendChild(tip);
      function activate(id, push) {
        secs.forEach(function (s) {
          var on = s.id === id;
          s.panel.style.display = on ? '' : 'none';
          if (s.btn) s.btn.classList.toggle('on', on);
          if (on) tip.textContent = (s.meta.tip || s.label) + '（本页分区为设置项，不是投放流程；流程见首页「上手引导」）';
        });
        if (push) { try { history.replaceState(null, '', '#' + id); } catch (e) { location.hash = id; } }
      }
      window.__acctActivate = activate;
      var initial = (location.hash || '').replace('#', '');
      activate(secs.some(function (s) { return s.id === initial; }) ? initial : secs[0].id, false);
      window.addEventListener('hashchange', function () {
        var h = (location.hash || '').replace('#', '');
        if (secs.some(function (s) { return s.id === h; })) activate(h, false);
      });
    }
  }

  // （原 buildParentReport / buildChild 已废弃并移除：它们的职责全部收敛到 buildUnified，
  //   避免"报表页一套、子页一套"再次造成形态分裂。）

  function render() {
    var host = document.getElementById('dirnav');
    if (!host) {
      // 自动挂载：页面没写 #dirnav 时，插到 #ctop 之后（与 console_top.js 自挂载行为一致）
      var ctop = document.getElementById('ctop');
      if (!ctop || !ctop.parentNode) return;
      host = document.createElement('div');
      host.id = 'dirnav'; host.className = 'panel dirnav'; host.style.padding = '10px 14px';
      if (ctop.nextSibling) ctop.parentNode.insertBefore(host, ctop.nextSibling);
      else ctop.parentNode.appendChild(host);
    }
    var path = location.pathname;
    var key = domainOf(path);
    if (!key) return;
    var d = DOMAIN[key];
    buildUnified(d, host, path, path === d.parent);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', render);
  else render();
})();
