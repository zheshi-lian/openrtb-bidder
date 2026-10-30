/* onboarding.js —— 上手引导清单（对标 AppLovin / 汇量 Mintegral 的 Onboarding Checklist）
 *
 * 设计要点：
 *   ① 明确分步：把"注册后该干什么"固化成一条可见链路，而不是让用户面对空白后台。
 *   ② 完成态自动判定：能查接口的一律查接口（充值余额 / 归因配置 / 素材 / 计划 / 审核），
 *      查不到的（SDK 接入、自检、收款）允许手动勾选，状态持久化到 localStorage。
 *   ③ 深链：每一步直达对应设置页，不做"只提示不给入口"。
 *
 * 用法：
 *   <div id="onb"></div> ... <script src="/onboarding.js"></script>
 *   Onboarding.mount('advertiser', 'onb');   // 或 Onboarding.mount('publisher', 'onb');
 */
window.Onboarding = (function () {
  function authJson(url) {
    var t = (window.Auth && Auth.get && Auth.get()) || {};
    return fetch(url, { headers: { Authorization: 'Bearer ' + (t.token || '') } })
      .then(function (r) { return r.json().catch(function () { return null; }); })
      .catch(function () { return null; });
  }
  function lsKey(role, id) { return 'applink_onb_' + role + '_' + id; }
  function n(v) { return Array.isArray(v) ? v.length : 0; }

  var STEPS = {
    advertiser: [
      { id: 'verify', title: '验证邮箱', desc: '验证后解锁充值与敏感操作；未验证也能浏览与建计划（对标 AppLovin：邮箱验证在准备阶段就近完成，不跳深层设置）',
        check: function () {
          return authJson('/api/account/me').then(function (d) {
            var v = d && Number(d.email_verified) === 1;
            return { done: v, hint: v ? '已验证 ✓' : '未验证' };
          });
        },
        action: function (r) {
          if (r && r.done) return '';
          return '<div class="ob-inline">' +
            '<input id="ob-verify-input" placeholder="邮箱验证码" maxlength="10">' +
            '<button id="ob-verify-btn" type="button">验证</button>' +
            '<button id="ob-resend-btn" type="button" class="ob-linkbtn">重发</button>' +
            '<span id="ob-verify-msg" class="ob-inlinemsg"></span></div>';
        } },
      { id: 'recharge', title: '账户充值', desc: '充值「账户余额（钱包）」后计划才会参拍；计划预算只是单条计划的花费上限（需先验证邮箱）',
        link: '/adv-account.html#sec-billing', linkText: '去充值',
        check: function () {
          return authJson('/api/advertiser/settings').then(function (d) {
            var b = (d && d.balance_cny) || 0;
            return { done: b > 0, hint: b > 0 ? ('余额 ¥' + Number(b).toFixed(2)) : '当前余额 ¥0.00' };
          });
        } },
      { id: 'attrib', title: '像素 / 归因接入', desc: 'Web 可先用第一方回传；App 配 AppsFlyer / Adjust / SKAN 后，ROAS 与 oCPI 才有真实转化口径',
        link: '/adv-account.html#sec-attribution', linkText: '去配置',
        check: function () {
          return authJson('/api/mmp/config').then(function (d) {
            var p = d && (d.partner || d.provider);
            return { done: !!p, hint: p ? ('已配置 ' + p) : '未配置（Web 可先用第一方；App 建议接入 MMP）' };
          });
        } },
      { id: 'creative', title: '上传 / 生成素材', desc: '新账户素材库为空，可一键获取示例素材立即开始；也可后续上传或用 AI 生成',
        link: function (r) { return (r && r.done) ? { href: '/adv-media.html', text: '查看素材库' } : null; },
        check: function () {
          return authJson('/api/creatives').then(function (d) {
            var all = n(d), ok = Array.isArray(d) ? d.filter(function (c) { return c.creative_status === 'approved'; }).length : 0;
            return { done: all > 0, hint: all ? (all + ' 个素材，其中 ' + ok + ' 个已通过 · 点右侧到素材库查看样式 / 管理') : '暂无素材' };
          });
        },
        action: function (r) {
          if (r && r.done) return '';
          return '<div class="ob-inline"><button id="ob-sample-btn" type="button">一键获取示例素材</button><span id="ob-sample-msg" class="ob-inlinemsg"></span></div>';
        } },
      { id: 'campaign', title: '创建广告计划', desc: '设置出价策略（CPM / CPA / oCPI / Target ROAS）与定向、频控',
        link: '/campaigns.html', linkText: '去建计划',
        check: function () {
          return authJson('/api/campaigns').then(function (d) {
            var c = n(d);
            return { done: c > 0, hint: c ? (c + ' 个计划') : '尚未创建计划' };
          });
        } },
      { id: 'review', title: '通过审核', desc: '计划与素材都需审核通过才会真实投放；驳回会显示原因，可修改后重提',
        link: '/campaigns.html', linkText: '查看审核状态',
        check: function () {
          return Promise.all([authJson('/api/campaigns'), authJson('/api/creatives')]).then(function (r) {
            var cs = r[0], cr = r[1];
            var cOk = Array.isArray(cs) && cs.some(function (c) { return c.review_status === 'approved'; });
            var kOk = Array.isArray(cr) && cr.some(function (c) { return c.creative_status === 'approved'; });
            return { done: !!(cOk && kOk), hint: (cOk ? '计划已通过' : '计划待审/被驳回') + ' · ' + (kOk ? '素材已通过' : '素材待审/被驳回') };
          });
        } }
    ],
    // 唯一 6 步（与 public/pub-kit.js、各页面进度条完全一致）。
    // Waterfall / 品类模板已从接入前置条件降级为可选优化，不再占用步骤编号。
    publisher: [
      { id: 'signup', title: '入驻与密钥', desc: '注册即生成两把钥匙：publishable_key（pk_，前端埋点、可公开）与 api_key（pub_，服务端报表 / 发奖签名）。不再把 api_key 塞进浏览器。',
        link: '/pub-account.html', linkText: '查看密钥',
        check: function () {
          return authJson('/api/publisher/key').then(function (d) {
            var hasPk = !!(d && d.publishable_key), hasSk = !!(d && d.api_key);
            return { done: hasPk && hasSk,
              hint: (hasPk ? 'publishable_key 已签发' : '缺 publishable_key') + ' · ' + (hasSk ? 'api_key 已签发' : '缺 api_key') };
          }).catch(function () { return { done: false, hint: '登录后自动读取' }; });
        } },
      { id: 'app', title: '添加应用', desc: 'Web 应用填站点域名；原生 App 填包名 / Bundle ID。后续广告单元必须挂在一个应用下。',
        link: '/ad_units.html#app', linkText: '去添加',
        check: function () {
          return authJson('/api/apps').then(function (d) {
            var a = Array.isArray(d) ? d : [];
            var plats = a.map(function (x) { return String(x.platform || '').toLowerCase(); });
            return { done: a.length > 0, platforms: plats,
              hint: a.length ? (a.length + ' 个应用（' + (plats.indexOf('web') >= 0 ? '含 Web' : '原生') + '）') : '还没有应用' };
          });
        } },
      { id: 'unit', title: '创建广告单元', desc: '默认激励视频 rewarded（转化率最高），格式 / 底价 / 策略已按最优值预填；创建后拿到 au_xxx。新接入底价先保持 0 验证填充。',
        link: '/ad_units.html#create', linkText: '去创建',
        check: function () {
          return authJson('/api/ad-units').then(function (d) {
            var a = Array.isArray(d) ? d : [];
            return { done: a.length > 0, hint: a.length ? (a.length + ' 个广告单元') : '尚无广告单元' };
          });
        } },
      { id: 'sdk', title: '接入 SDK / 埋点', desc: 'Web 贴 div（激励视频用 load/show 指令式）；原生 App 用 iOS / Android / Unity SDK。第 4 步会按你的应用平台自动选入口。',
        manual: true,
        check: function () {
          return authJson('/api/apps').then(function (d) {
            var a = Array.isArray(d) ? d : [];
            var plats = a.map(function (x) { return String(x.platform || '').toLowerCase(); });
            var hasWeb = plats.indexOf('web') >= 0;
            return { done: false, platforms: plats,
              hint: hasWeb ? '检测到 Web 应用 → 走 Web 接入引导' : '检测到原生应用 → 走原生 SDK 文档' };
          }).catch(function () { return { done: false, hint: '' }; });
        },
        link: function (r) {
          var plats = (r && r.platforms) || [];
          var hasWeb = plats.indexOf('web') >= 0;
          return hasWeb ? { href: '/publisher.html#platform', text: 'Web 接入引导' }
            : { href: '/sdk-guide.html', text: '原生 SDK 文档' };
        } },
      { id: 'check', title: '集成自检', desc: '验证竞价请求已到达、平台是否给出原因（nbr）。自检只读真实数据，不伪造胜出。', link: '/integrity.html', linkText: '详细自检页',
        check: function () {
          return authJson('/api/publisher/integrity').then(function (d) {
            var real = Number((d && d.requests) || 0), test = Number((d && d.test_requests) || 0);
            var total = Number((d && d.total_requests) || (real + test));
            return { done: total > 0,
              hint: total > 0
                ? ('已收到 ' + total + ' 次竞价请求（真实 ' + real + ' · 测试 ' + test + '）')
                : '还没收到请求：先贴码并刷新页面' };
          }).catch(function () { return { done: false, hint: '' }; });
        },
        action: function () {
          return '<div class="ob-inline">' +
            '<button id="ob-check-btn" type="button">一键自检</button>' +
            '<button id="ob-testad-btn" type="button" class="ob-linkbtn">发一次真实竞价</button>' +
            '<span id="ob-check-msg" class="ob-inlinemsg"></span></div>';
        } },
      { id: 'pay', title: '收款与结算', desc: '补全收款方式后，收益才会进入结算打款流程；余额与出款单都在「账户 / 结算」查看。发起提现前账号需完成邮箱验证（账号设置 → 邮箱验证）——这是防冒领的硬门槛，建议顺手一起办了。',
        link: '/pub-account.html#pay', linkText: '去补全', manual: true }
    ]
  };

  // 步骤 ID / 标题 / 默认链接以 PubKit.STEPS 为唯一事实源：
  // 概览的完整清单与本文件里的检查逻辑共用同一组 ID，避免再出现 key/signup、payout/pay 两套写法。
  (function syncPublisherSteps() {
    if (!window.PubKit || !Array.isArray(window.PubKit.STEPS)) return;
    var byId = {};
    window.PubKit.STEPS.forEach(function (m) { if (m && m.id) byId[m.id] = m; });
    (STEPS.publisher || []).forEach(function (s) {
      var m = byId[s.id];
      if (!m) return;
      s.title = m.title;
      s.hint = m.hint;
      if (!s.link) s.link = m.href;
      if (!s.linkText) s.linkText = '前往';
    });
  })();

  var TITLES = { advertiser: '上手引导 · 开通清单', publisher: '上手引导 · 接入清单' };
  var SUBS = {
    advertiser: '按 验证邮箱 → 充值 → 归因接入 → 素材 → 建计划 → 审核 的顺序完成即可开始投放；已完成项自动勾选（对标 AppLovin ADVERTISE Onboarding）。',
    publisher: '唯一 6 步：入驻与密钥 → 添加应用 → 创建广告单元 → 接入 SDK/埋点 → 集成自检 → 收款与结算。已完成项自动勾选；每一步的详细做法见 <a href="/publisher.html" style="color:#a78bfa">接入指南</a>，Waterfall / 品类模板是可选优化，不是接入前置条件。'
  };

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  function getAuth() { return (window.Auth && Auth.get && Auth.get()) || {}; }
  function postJson(url, body) {
    var t = getAuth();
    return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (t.token || '') }, body: JSON.stringify(body || {}) });
  }
  // 内联动作接线：邮箱验证（就近完成，对标 AppLovin）与一键获取示例素材（素材步骤空库时）。
  // 完成后重新 mount 以刷新完成态与进度。
  function wireInlineActions(role, elId) {
    var vbtn = document.getElementById('ob-verify-btn');
    if (vbtn) vbtn.onclick = async function () {
      var a = getAuth(); var code = (document.getElementById('ob-verify-input').value || '').trim();
      var msg = document.getElementById('ob-verify-msg');
      if (!code) { if (msg) { msg.style.color = '#f87171'; msg.textContent = '请输入验证码'; } return; }
      if (msg) { msg.style.color = '#9aa0ad'; msg.textContent = '验证中…'; }
      try {
        var r = await postJson('/api/signup/verify-email', { username: a.username || a.u, code: code, type: a.type || a.t || 'advertiser' });
        var d = await r.json().catch(function () { return {}; });
        if (r.ok && d.ok) { if (msg) { msg.style.color = '#34d399'; msg.textContent = '✓ 已验证'; } mount(role, elId); }
        else { if (msg) { msg.style.color = '#f87171'; msg.textContent = d.error || '验证失败'; } }
      } catch (e) { if (msg) { msg.style.color = '#f87171'; msg.textContent = '请求失败'; } }
    };
    var rbtn = document.getElementById('ob-resend-btn');
    if (rbtn) rbtn.onclick = async function () {
      var a = getAuth(); var msg = document.getElementById('ob-verify-msg');
      if (msg) { msg.style.color = '#9aa0ad'; msg.textContent = '发送中…'; }
      try {
        var r = await postJson('/api/signup/resend-verify', { username: a.username || a.u, type: a.type || a.t || 'advertiser' });
        var d = await r.json().catch(function () { return {}; });
        if (r.ok && d.ok && d.sent_via === 'mail') { if (msg) { msg.style.color = '#34d399'; msg.textContent = '✓ 已发送至 ' + d.sent_to; } }
        else { if (msg) { msg.style.color = '#f87171'; msg.textContent = d.note || d.error || '发送失败'; } }
      } catch (e) { if (msg) { msg.style.color = '#f87171'; msg.textContent = '请求失败'; } }
    };
    // 媒体「集成自检」就近一键跑（对标 AdMob/MAX：自检是按钮，不是文档里的链接）。
    // ① 一键自检 = 只读 GET /api/publisher/integrity；② 发一次真实竞价 = POST /ssp/bid。
    // 不再调用 /api/publisher/test-win 伪造胜出：自检页只认真实 bid_win_log（is_test=0）。
    var ckbtn = document.getElementById('ob-check-btn');
    async function runPubCheck(afterTrigger) {
      var msg = document.getElementById('ob-check-msg');
      if (msg) { msg.style.color = '#9aa0ad'; msg.textContent = '自检中…'; }
      try {
        var d = await authJson('/api/publisher/integrity');
        if (!d || d.error) { if (msg) { msg.style.color = '#f87171'; msg.textContent = d && d.error ? d.error : '自检失败'; } return; }
        var bad = (d.checks || []).filter(function (c) { return !c.ok; });
        if (msg) {
          msg.style.color = bad.length ? '#fbbf24' : '#34d399';
          msg.textContent = (bad.length ? (bad.length + ' 项未通过：' + bad.map(function (c) { return c.item; }).join('、')) : '全部通过 ✓') +
            ' · 真实请求 ' + (d.requests || 0) + ' / 测试请求 ' + (d.test_requests || 0) +
            ' / 胜出 ' + (d.wins || 0) + ' / 填充率 ' +
            (d.fill_rate == null ? '—' : (Number(d.fill_rate) * 100).toFixed(1) + '%');
        }
        if (!bad.length && afterTrigger) mount('publisher', elId);   // 首次真正跑通 → 刷新完成态
      } catch (e) { if (msg) { msg.style.color = '#f87171'; msg.textContent = '请求失败'; } }
    }
    if (ckbtn) ckbtn.onclick = function () { runPubCheck(true); };
    var tadbtn = document.getElementById('ob-testad-btn');
    if (tadbtn) tadbtn.onclick = async function () {
      var a = getAuth(); tadbtn.disabled = true;
      var msg = document.getElementById('ob-check-msg');
      if (msg) { msg.style.color = '#9aa0ad'; msg.textContent = '发送真实竞价中…'; }
      try {
        // 取本域名下任意一个启用中的单元，让请求能过归属校验；没有单元则用测试 ID
        var units = await authJson('/api/ad-units').catch(function () { return []; });
        var auid = (Array.isArray(units) && units[0] && units[0].ad_unit_id) || 'au_test_native_001';
        await fetch('/ssp/bid', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: 'selfcheck-' + Date.now(),
            imp: [{ id: 'imp1', banner: { w: 300, h: 250 }, bidfloor: 0, ext: { ad_unit_id: auid, ad_type: 'banner' } }],
            site: { domain: a.scope || a.s || '', page: location.href },
            device: { ua: navigator.userAgent, os: 'web', w: 390, h: 844, ip: '127.0.0.1' },
            at: 2, tmax: 500, ext: { test: true } }) }).catch(function () {});
      } catch (e) {}
      tadbtn.disabled = false;
      await runPubCheck(true);
    };
    var sbtn = document.getElementById('ob-sample-btn');
    if (sbtn) sbtn.onclick = async function () {
      var msg = document.getElementById('ob-sample-msg'); sbtn.disabled = true;
      if (msg) { msg.style.color = '#9aa0ad'; msg.textContent = '下发中…'; }
      try {
        var r = await postJson('/api/advertiser/sample-creatives', {});
        var d = await r.json().catch(function () { return {}; });
        if (r.ok && d.ok) { if (msg) { msg.style.color = '#34d399'; msg.textContent = '✓ ' + (d.message || ('已下发 ' + d.count + ' 支')); } mount(role, elId); }
        else if (d && d.code === 'NEED_LANDING') {
          // 没有落地页就不造「点了不跳转」的素材：就地收一个 URL，存进资料后重试一次
          if (msg) {
            msg.style.color = '#fbbf24';
            msg.innerHTML = '先填落地页才能生成可参拍的素材：' +
              '<input id="ob-lp-input" placeholder="https://你的站点/landing" style="margin-left:6px;padding:5px 8px;border-radius:6px;border:1px solid #334155;background:#0b1220;color:#e2e8f0;font-size:12px;width:210px">' +
              '<button id="ob-lp-save" type="button" style="margin-left:6px;padding:5px 10px;border-radius:6px;border:1px solid #334155;background:#1e293b;color:#e2e8f0;font-size:12px;cursor:pointer">保存并生成</button>';
            var save = document.getElementById('ob-lp-save');
            if (save) save.onclick = async function () {
              var url = String((document.getElementById('ob-lp-input') || {}).value || '').trim();
              if (!/^https?:\/\/[^\s]+$/i.test(url)) { msg.style.color = '#f87171'; msg.textContent = '落地页需以 http:// 或 https:// 开头'; return; }
              save.disabled = true; msg.style.color = '#9aa0ad'; msg.textContent = '保存中…';
              try {
                var _t = getAuth();
                await fetch('/api/advertiser/profile', { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (_t.token || '') }, body: JSON.stringify({ landing_url: url }) });
                var r2 = await postJson('/api/advertiser/sample-creatives', {});
                var d2 = await r2.json().catch(function () { return {}; });
                if (r2.ok && d2.ok) { msg.style.color = '#34d399'; msg.textContent = '✓ ' + (d2.message || '已生成示例素材'); mount(role, elId); }
                else { msg.style.color = '#f87171'; msg.textContent = d2.error || '生成失败，请到账户资料检查落地页'; save.disabled = false; }
              } catch (e) { msg.style.color = '#f87171'; msg.textContent = '保存失败：' + e.message; save.disabled = false; }
            };
          }
          sbtn.disabled = false;
        }
        else { if (msg) { msg.style.color = '#f87171'; msg.textContent = d.error || '获取失败'; } sbtn.disabled = false; }
      } catch (e) { if (msg) { msg.style.color = '#f87171'; msg.textContent = '请求失败'; } sbtn.disabled = false; }
    };
  }

  // 开投即自动生成启动素材（opt-in，服务端 advertiser_settings.auto_creative 默认开）：
  // 仅当「素材」步未完成（素材库为空）时后台拉一次；每次页面加载只尝试一次，避免与 re-mount 循环。
  var _autoStarterTried = false;
  async function maybeAutoStarter(role, elId, results) {
    if (role !== 'advertiser' || _autoStarterTried) return;
    var steps = STEPS[role] || [];
    var idx = -1; for (var i = 0; i < steps.length; i++) { if (steps[i].id === 'creative') { idx = i; break; } }
    if (idx < 0) return;
    var r = (results && results[idx]) || {};
    if (r.done) return;                 // 已有素材，不自动
    _autoStarterTried = true;
    try {
      var msg = document.getElementById('ob-sample-msg');
      if (msg) { msg.style.color = '#9aa0ad'; msg.textContent = '正在为你自动生成启动创意…'; }
      var resp = await postJson('/api/advertiser/auto-starter', {});
      var d = await resp.json().catch(function () { return {}; });
      if (resp.ok && d.ok && !d.skipped && !d.already && msg) { msg.style.color = '#34d399'; msg.textContent = '✓ ' + (d.message || ('已自动生成 ' + (d.count || 3) + ' 支启动创意')); }
      mount(role, elId);                // 刷新完成态与素材数
    } catch (e) {}
  }

  async function mount(role, elId) {
    var host = document.getElementById(elId);
    var steps = STEPS[role];
    if (!host || !steps) return;
    var hiddenKey = 'applink_onb_hidden_' + role;
    if (localStorage.getItem(hiddenKey) === '1') return;

    host.innerHTML = '<div class="onb-card"><div class="onb-hd"><b>' + TITLES[role] + '</b>' +
      '<span class="onb-prog" id="onb-prog">检查中…</span>' +
      '<button class="onb-x" id="onb-x" title="不再显示">✕</button></div>' +
      '<div class="onb-sub">' + SUBS[role] + '</div><div class="onb-steps" id="onb-steps"></div></div>';

    document.getElementById('onb-x').onclick = function () {
      localStorage.setItem(hiddenKey, '1');
      host.innerHTML = '';
    };

    // 并行判定完成态
    var results = await Promise.all(steps.map(function (s) {
      if (!s.check) return Promise.resolve(null);   // manual
      return s.check().catch(function () { return { done: false, hint: '状态获取失败' }; });
    }));

    // 自动折叠（2026-10-30 体验走查）：完成 ≥4 步后，整卡清单不再占首屏——收成一行进度条，
    // 可「展开清单」回看，可 ✕ 永久关闭。归属裁决：概览页保留（收款/自检不属于单元页职责），
    // 但默认不再推给已完成接入的老账号。
    var doneEarly = steps.filter(function (s, i) {
      return s.manual ? localStorage.getItem(lsKey(role, s.id)) === '1' : !!(results[i] && results[i].done);
    }).length;
    var compactKey = 'applink_onb_compact_' + role;
    if (doneEarly >= steps.length - 2 && sessionStorage.getItem(compactKey) !== '0') {
      host.innerHTML = '<div style="display:flex;gap:10px;align-items:center;padding:9px 12px;border:1px solid #234a35;background:#12241a;border-radius:8px;font-size:12.5px">' +
        '<span>✅ 上手引导 ' + doneEarly + ' / ' + steps.length + ' 已完成——接入主链路已基本走完</span>' +
        '<a href="#" id="onb-expand" style="color:#a78bfa">展开清单</a>' +
        '<span style="flex:1"></span><button class="onb-x" id="onb-x2" title="不再显示">✕</button></div>';
      document.getElementById('onb-expand').onclick = function (e) { e.preventDefault(); sessionStorage.setItem(compactKey, '0'); mount(role, elId); };
      document.getElementById('onb-x2').onclick = function () { localStorage.setItem(hiddenKey, '1'); host.innerHTML = ''; };
      return;
    }

    var box = document.getElementById('onb-steps');
    box.innerHTML = steps.map(function (s, i) {
      var manualDone = s.manual && localStorage.getItem(lsKey(role, s.id)) === '1';
      var r = results[i] || {};
      var done = s.manual ? manualDone : !!r.done;
      var hint = s.manual ? (manualDone ? '已手动标记完成' : '无法自动检测，完成后请手动勾选') : (r.hint || '');
      var act = s.action ? (typeof s.action === 'function' ? s.action(r) : s.action) : '';
      var linkInfo = s.link ? (typeof s.link === 'function' ? s.link(r) : { href: s.link, text: s.linkText }) : null;
      return '<div class="onb-step' + (done ? ' done' : '') + '" data-i="' + i + '">' +
        '<span class="onb-dot" data-toggle="' + (s.manual ? s.id : '') + '" title="' + (s.manual ? '点击标记完成/未完成' : '') + '">' + (done ? '✓' : '') + '</span>' +
        '<div class="onb-body"><div class="onb-t">' + esc(s.title) + '</div>' +
        '<div class="onb-d">' + esc(s.desc) + '</div>' +
        (hint ? '<div class="onb-hint">' + esc(hint) + '</div>' : '') +
        (act ? '<div class="ob-act">' + act + '</div>' : '') + '</div>' +
        (linkInfo ? '<a class="onb-go" href="' + linkInfo.href + '">' + esc(linkInfo.text || '前往') + ' →</a>' : '') + '</div>';
    }).join('');

    // 手动步骤：点圆点切换完成态
    box.querySelectorAll('.onb-dot[data-toggle]').forEach(function (d) {
      d.onclick = function () {
        var id = d.getAttribute('data-toggle'); if (!id) return;
        var k = lsKey(role, id);
        var cur = localStorage.getItem(k) === '1';
        if (cur) localStorage.removeItem(k); else localStorage.setItem(k, '1');
        mount(role, elId);
      };
    });

    // 内联动作（邮箱验证 / 一键获取示例素材）
    wireInlineActions(role, elId);
    // 开投即自动生成启动素材（对标 AppLovin onboarding 自动出素材）：空库且未关闭自动时，后台拉一次
    maybeAutoStarter(role, elId, results);

    var doneCount = steps.filter(function (s, i) {
      return s.manual ? localStorage.getItem(lsKey(role, s.id)) === '1' : !!(results[i] && results[i].done);
    }).length;
    document.getElementById('onb-prog').textContent = doneCount + ' / ' + steps.length + ' 已完成';
  }

  // 样式注入（只注入一次）
  (function inject() {
    if (document.getElementById('onb-css')) return;
    var st = document.createElement('style'); st.id = 'onb-css';
    st.textContent =
      '.onb-card{background:#15171f;border:1px solid #2a2e3a;border-radius:10px;padding:14px 16px;margin:12px 0}' +
      '.onb-hd{display:flex;align-items:center;gap:10px;font-size:14px;color:#eceef2}' +
      '.onb-hd b{font-size:15px}' +
      '.onb-prog{font-size:12px;color:#9aa0ad}' +
      '.onb-x{margin-left:auto;background:transparent;border:0;color:#9aa0ad;cursor:pointer;font-size:13px}' +
      '.onb-x:hover{color:#f87171}' +
      '.onb-sub{font-size:12px;color:#9aa0ad;line-height:1.6;margin:4px 0 10px}' +
      '.onb-steps{display:flex;flex-direction:column;gap:8px}' +
      '.onb-step{display:flex;align-items:flex-start;gap:10px;padding:9px 11px;border:1px solid #2a2e3a;border-radius:8px;background:#12141a}' +
      '.onb-step.done{border-color:#234a35;background:#12241a}' +
      '.onb-dot{flex:none;width:20px;height:20px;border-radius:50%;border:1px solid #343946;color:#34d399;font-size:12px;line-height:19px;text-align:center;margin-top:1px}' +
      '.onb-step.done .onb-dot{background:#16321f;border-color:#234a35}' +
      '.onb-dot[data-toggle]{cursor:pointer}' +
      '.onb-dot[data-toggle]:hover{border-color:#8b5cf6}' +
      '.onb-body{flex:1;min-width:0}' +
      '.onb-t{font-size:13px;color:#eceef2;font-weight:600}' +
      '.onb-step.done .onb-t{color:#86efac}' +
      '.onb-d{font-size:12px;color:#9aa0ad;margin-top:2px}' +
      '.onb-hint{font-size:11.5px;color:#7f8c8d;margin-top:3px}' +
      '.onb-go{flex:none;font-size:12px;color:#a78bfa;text-decoration:none;align-self:center;white-space:nowrap}' +
      '.onb-go:hover{text-decoration:underline}' +
      '.ob-inline{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:7px}' +
      '.ob-inline input{width:110px;padding:4px 8px;background:#0e1830;border:1px solid #343946;color:#eceef2;border-radius:6px;font-size:12px}' +
      '.ob-inline button{padding:4px 10px;font-size:12px;background:#8b5cf6;color:#fff;border:0;border-radius:6px;cursor:pointer}' +
      '.ob-inline button:disabled{opacity:.55;cursor:not-allowed}' +
      '.ob-inline .ob-linkbtn{background:transparent;color:#a78bfa;border:1px solid #343946}' +
      '.ob-inlinemsg{font-size:11.5px}';
    document.head.appendChild(st);
  })();

  // 真实进度（2026-10-30）：返回第一个未完成步骤的 id（全部完成返回 ''）。
  // 供 ad_units.html 等"当前步骤"卡片使用——此前硬编码 'unit'，老账号永远显示第 3/6 步。
  function firstUndone(role) {
    var steps = STEPS[role] || [];
    return Promise.all(steps.map(function (s) {
      if (!s.check) return Promise.resolve(null);
      return s.check().catch(function () { return { done: false, hint: '状态获取失败' }; });
    })).then(function (rs) {
      for (var i = 0; i < steps.length; i++) {
        var done = steps[i].manual ? (localStorage.getItem(lsKey(role, steps[i].id)) === '1') : !!(rs[i] && rs[i].done);
        if (!done) return steps[i].id;
      }
      return '';
    });
  }

  return { mount: mount, STEPS: STEPS, firstUndone: firstUndone };
})();
