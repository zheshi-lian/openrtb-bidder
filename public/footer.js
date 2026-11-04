/* footer.js —— 全站共享页脚（信任与转化兜底）
 *
 * 定位（2026-11-05 收紧，用户裁定）：
 *   页脚不是第二套导航——全量链接由顶部导航（nav.js，同页挂载）承担，
 *   页脚只保留两类：①转化兜底（注册 / 演示 / 定价 / 文档）②信任合规（法律文件）。
 *   免费产品=跑通平台的示例，不逐个进页脚，只保留 1 个目录入口 /free-tools.html
 *   （免费产品详情由 nav.js「Resources」组与目录页承担）。
 *   ads.txt / app-ads.txt / sellers.json / 素材署名 下沉到 /compliance.html「透明度文件」段
 *   （机器按固定根路径直读，人工入口在合规页，页脚不再占位）。
 *
 * 覆盖范围：只挂在【公开页面】（官网 / 文档 / 免费工具 / 演示）。
 *   控制台页面不挂——那些是需要登录的操作界面，页脚会干扰操作，且无 SEO 价值。
 *
 * 用法：<script src="/footer.js?v=内容哈希（md5前10位）"></script>（放在 </body> 前即可，位置自挂载）
 *   ⚠ 改完必须全量刷 ?v=（带 ?v= 的静态资源是 immutable 长缓存，漏一页该页访客看一年旧页脚）。
 */
(function () {
  if (document.getElementById('applink-footer')) return;   // 页面已有手写页脚时不叠加

  var CSS =
    '#applink-footer{border-top:1px solid rgba(255,255,255,.08);margin-top:38px;padding:24px 20px 30px;' +
    'color:#94a3b8;font:13px/1.75 "Montserrat",-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;background:rgba(8,13,26,.6)}' +
    '#applink-footer .fin{max-width:1180px;margin:0 auto}' +
    '#applink-footer .fnav{display:flex;flex-wrap:wrap;gap:26px;margin-top:12px}' +
    '#applink-footer .fnav>div{display:flex;flex-wrap:wrap;gap:13px;align-items:center}' +
    '#applink-footer .fk{color:#e2e8f4;font-weight:700;margin-right:3px}' +
    '#applink-footer a{color:#94a3b8;text-decoration:none}' +
    '#applink-footer a:hover{color:#a78bfa}' +
    '#applink-footer .note{margin-top:14px;font-size:12px;color:#64748b;line-height:1.7}' +
    '@media(max-width:640px){#applink-footer .fnav{gap:14px}}';

  var GROUPS = [
    ['平台', [
      ['/demo.html', '演示中心'],
      ['/pricing.html', '定价'],
      ['/register.html', '广告主注册'],
      ['/register.html#publisher', '开发者入驻'],
      ['/docs.html', '接入文档'],
      ['/free-tools.html', '免费产品体验']
    ]],
    ['信任', [
      ['/compliance.html', '合规与测试说明'],
      ['/privacy.html', '隐私政策'],
      ['/terms.html', '服务条款'],
      ['/help.html', '帮助中心']
    ]]
  ];

  var html = '<div class="fin">' +
    '<div><a class="fk" href="/home.html">AppLink · LinkOS</a> · AI 驱动的全自动增长平台（广告主增长 · 开发者变现 · 竞价引擎）</div>' +
    '<div class="fnav">';

  GROUPS.forEach(function (g) {
    html += '<div><span class="fk">' + g[0] + '</span>';
    g[1].forEach(function (a) { html += '<a href="' + a[0] + '">' + a[1] + '</a>'; });
    html += '</div>';
  });

  html += '</div>' +
    '<div class="note">报价响应、成交扣费与归因效果是不同环节；实际账务以平台服务器记录和双方对账为准。</div>' +
    '<div class="note">© 2026 AppLink · dellai.xyz · 为广告主和开发者构建可衡量的回报闭环</div>' +
        '</div>';

  function mount() {
    if (document.getElementById('applink-footer')) return;
    if (!document.head || !document.body) return;
    var st = document.createElement('style');
    st.textContent = CSS;
    document.head.appendChild(st);
    var f = document.createElement('footer');
    f.id = 'applink-footer';
    f.innerHTML = html;
    document.body.appendChild(f);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
