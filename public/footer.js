/* footer.js —— 全站共享页脚（兼站点地图）
 *
 * 为什么做成自包含组件：
 *   全站 56 个页面里只有 3 个有 <footer>，站点地图无从谈起。
 *   逐个页面手写会让文案与链接再次分散成 56 份（和导航曾经的问题一模一样），
 *   所以这里做成一个零依赖、自带样式的组件，页面只需在 </body> 前引入一次。
 *
 * 覆盖范围：只挂在【公开页面】（官网 / 文档 / 免费工具 / 演示）。
 *   控制台页面不挂——那些是需要登录的操作界面，页脚会干扰操作，且无 SEO 价值。
 *
 * 用法：<script src="/footer.js?v=内容哈希（md5前10位）"></script>（放在 </body> 前即可，位置自挂载）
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
    ['产品', [
      ['/home.html', '首页'],
      ['/demo.html', '演示中心'],
      ['/product-spec.html', '产品说明书'],
      ['/pricing.html', '定价'],
      ['/publisher-demo.html', '开发者演示平台']
    ]],
    ['接入', [
      ['/register.html', '广告主注册'],
      ['/register.html#publisher', '开发者入驻'],
      ['/docs.html', '接入文档'],
      ['/sdk-guide.html', 'SDK 接入'],
      ['/dsp.html', 'DSP 接入']
    ]],
    ['免费产品', [
      ['/free-tools.html', '全部免费产品'],
      ['/astro/', 'AI 星座运势'],
      ['/tool/ziwei.html', 'AI 紫微斗数'],
      ['/tool/image-tool.html', 'AI 美图 · 文生图'],
      ['/tool/homework.html', '家庭作业本'],
      ['/tool/writing-assistant.html', 'AI 写作'],
      ['/app-report.html', 'App 情报查询'],
      ['/tool/ecpm-score.html', 'eCPM′ 打分器']
    ]],
    ['信任', [
      ['/compliance.html', '合规与测试说明'],
      ['/ads.txt', 'ads.txt'],
      ['/app-ads.txt', 'app-ads.txt'],
      ['/sellers.json', 'sellers.json']
    ]]
  ];

  var html = '<div class="fin">' +
    '<div>AppLink · LinkOS · AI 驱动的全自动增长平台（广告主增长 · 开发者变现 · LinkOS 竞价引擎）</div>' +
    '<div class="fnav">';

  GROUPS.forEach(function (g) {
    html += '<div><span class="fk">' + g[0] + '</span>';
    g[1].forEach(function (a) { html += '<a href="' + a[0] + '">' + a[1] + '</a>'; });
    html += '</div>';
  });

  html += '</div>' +
    '<div class="note">报价响应、成交扣费与归因效果是不同环节；实际账务以平台服务器记录和双方对账为准。</div>' +
    '<div class="note">注册与合作咨询：<a href="/help.html">帮助中心</a> · 合规与账务联系见<a href="/compliance.html">合规与测试说明</a>。</div>' +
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
