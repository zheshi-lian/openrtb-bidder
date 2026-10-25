# -*- coding: utf-8 -*-
"""
把 public/console.html 里 12 个异质区块按性质拆开。

背景（第一性原理）：
  console.html 一个页面同时承担了三种性质完全不同的东西 ——
    A 经营总览：概览 / 广告主·计划 / 媒体方 / 激励审计 / 账号管理（运营每天都看）
    B 情报工具：App SDK 指纹 / 商店元数据 / 广告主选量 / 跨端关联 / 数据资产（BD 与调研用）
    C 内部实验：变现效率基准 / 意图推荐 / MVP 沙箱 / 数据合作社（验证用，不是日常运营）
  三种性质挤在一个页面 → 页内 12 颗 pill，且 B/C 带着 P1/P2/P3、②、③、L1 这类
  【内部研发优先级编号】直接进 UI，用户无法预测"某个东西该在哪"。

拆分结果：
  console.html    只留 A（5 个区块，性质统一 = 平台的经营对象）
  ops-intel.html  承载 B（情报台）
  ops-lab.html    承载 C（实验台）

实现：按【内容标记】定位片段，不依赖行号（行号会漂移，标记不会）。
     模板里的 { } 一律用 @@KEY@@ 占位 + replace —— 业务 JS 里有大量花括号，
     用 str.format 会直接 KeyError。
改前备份 console_改前备份_20261020.html。
"""
import io, os, shutil

PUB = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'public')
SRC = os.path.join(PUB, 'console.html')

src = io.open(SRC, encoding='utf-8').read()
lines = src.split('\n')


def find_line(needle, start=0):
    """返回包含 needle 的行索引(0-indexed)，找不到抛异常"""
    for i in range(start, len(lines)):
        if needle in lines[i]:
            return i
    raise AssertionError('找不到标记：' + needle)


def seg(start_needle, end_needle):
    """取从 start_needle 所在行 到 end_needle 所在行之前 的全部内容"""
    a = find_line(start_needle)
    b = find_line(end_needle, a + 1)
    return '\n'.join(lines[a:b])


def tpl(s, **kw):
    for k, v in kw.items():
        s = s.replace('@@' + k + '@@', v)
    return s


# ── 备份 ────────────────────────────────────────────────────────────
bak = os.path.join(PUB, 'console_改前备份_20261020.html')
if not os.path.exists(bak):
    shutil.copy2(SRC, bak)
    print('备份 -> ' + os.path.basename(bak))

# ── 抽取片段 ────────────────────────────────────────────────────────
HTML = {
    'mon':    seg('<!-- P1：变现效率基准', '<!-- P2 + P3 -->'),
    'ai23':   seg('<!-- P2 + P3 -->', '<!-- 数据资产盘点'),
    'assets': seg('<!-- 数据资产盘点', '<!-- L1 商店元数据'),
    'l1':     seg('<!-- L1 商店元数据', '<!-- ② 广告主获客情报'),
    'mkt':    seg('<!-- ② 广告主获客情报', '<!-- ③ 跨端身份关联'),
    'xlink':  seg('<!-- ③ 跨端身份关联', '<!-- App SDK 情报'),
    'sdk':    seg('<!-- App SDK 情报', '<div id="sec-overview"'),
}
JS = {
    'sdk':    seg('function sdkChips(list, kind)', '// ===== BD 线索（内部工具）====='),
    'bd':     seg('// ===== BD 线索（内部工具）=====', '// ===== L1 商店元数据 ====='),
    'l1':     seg('// ===== L1 商店元数据 =====', '// ===== ② 广告主选量情报 ====='),
    'market': seg('// ===== ② 广告主选量情报 =====', '// ===== ③ 跨端身份关联 ====='),
    'cross':  seg('// ===== ③ 跨端身份关联 =====', '// ===== P1 变现效率 ====='),
    'bench':  seg('// ===== P1 变现效率 =====', '// ===== P2 / P3 ====='),
    'p23':    seg('// ===== P2 / P3 =====', '// ===== 数据资产盘点 ====='),
    'assets': seg('// ===== 数据资产盘点 =====', '// 为所有已注册媒体抓 app-ads.txt'),
    'crawl':  seg('// 为所有已注册媒体抓 app-ads.txt', 'function rowAdv(c)'),
}

# 断言：抽出来的确实是预期内容，防止标记漂移后静默抽错
assert HTML['mon'].lstrip().startswith('<!-- P1'), HTML['mon'][:40]
assert HTML['sdk'].lstrip().startswith('<!-- App SDK'), HTML['sdk'][:40]
assert 'id="sec-mkt"' in HTML['mkt']
assert 'id="sec-xlink"' in HTML['xlink']
assert 'id="sec-l1"' in HTML['l1']
assert 'id="sec-assets"' in HTML['assets']
assert 'function sdkChips' in JS['sdk'] and 'function loadSdk' in JS['sdk']
assert 'function loadBd(' in JS['bd'] and 'BD_STATUS' in JS['bd']
assert 'function loadL1' in JS['l1'] and 'function fmtInstalls' in JS['l1']
assert 'function loadMarket' in JS['market']
assert 'function loadCross' in JS['cross'] and 'function scanCross' in JS['cross']
assert 'function loadBenchmark' in JS['bench'] and 'function loadMixed' in JS['bench']
assert 'function loadSandbox' in JS['p23'] and 'function loadCoop' in JS['p23']
assert 'function loadAssets' in JS['assets']
assert 'function crawlAllPubs' in JS['crawl'] and 'function crawlAds' in JS['crawl']
print('片段断言通过')

# ── 模板 ────────────────────────────────────────────────────────────
HEAD = '''<!DOCTYPE html>
<html lang="zh-CN"><head>
<meta charset="utf-8">
<script src="/admin.js"></script>
<title>@@title@@</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  *{box-sizing:border-box}
  body{margin:0;font-family:'Microsoft YaHei',system-ui,sans-serif;background:#0b1220;color:#e5e7eb}
  .kpis{display:flex;gap:12px;padding:0;flex-wrap:wrap}
  .kpi{flex:1;min-width:150px;background:#111827;border:1px solid #1f2937;border-radius:10px;padding:12px}
  .kpi .lab{font-size:12px;color:#94a3b8}
  .kpi .val{font-size:20px;font-weight:700;margin-top:6px;color:#fbbf24}
  table{width:100%;border-collapse:collapse;font-size:12.5px}
  th,td{padding:8px 10px;border-bottom:1px solid #1f2937;text-align:left;white-space:nowrap}
  th{color:#94a3b8;font-weight:600}
  .tablewrap{overflow-x:auto}
  .box{background:#111827;border:1px solid #1f2937;border-radius:10px;margin:14px 0 18px;padding:14px}
  .box h3{margin:0 0 10px;font-size:14px}
  .filter{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:8px}
  button{background:#f59e0b;color:#111827;border:0;border-radius:6px;padding:5px 10px;font-size:12px;font-weight:700;cursor:pointer}
  button.gh{background:#374151;color:#e5e7eb}
  input{padding:5px 8px;border-radius:6px;border:1px solid #374151;background:#0b1220;color:#e5e7eb;width:80px;font-size:12px}
  input.w{width:220px}
  .tag{font-size:11px;padding:2px 6px;border-radius:4px;background:#065f46;color:#d1fae5}
  .tag.off{background:#7f1d1d;color:#fee2e2}
  .muted{color:#64748b}
  .sec{padding:0}
  .sec-hide{display:none}
</style>
<link rel="stylesheet" href="/design.css">
</head>
<body>
<div id="ctop" class="ctop bar"></div>
<div id="dirnav" class="dirnav panel" style="padding:10px 14px"></div>
<header>
  <b>@@h1@@</b>
  <span class="hint">@@hint@@</span>
</header>
<div class="wrap" style="padding:14px 22px 40px">
<div style="padding:0 0 4px">
  <div class="dir-list" id="@@tabsid@@">
@@tabs@@
  </div>
</div>
'''

JS_COMMON = '''<script>
var BASE = location.origin;
  function yuan(micros) { return (Number(micros || 0) / 1e6).toFixed(2); }
  function kpi(lab, val) { return '<div class="kpi"><div class="lab">' + lab + '</div><div class="val">' + val + '</div></div>'; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function fmtInstalls(n) {
    n = Number(n) || 0;
    if (!n) return '<span class="muted">-</span>';
    if (n >= 1e8) return (n / 1e8).toFixed(1) + ' 亿';
    if (n >= 1e4) return (n / 1e4).toFixed(0) + ' 万';
    return String(n);
  }

  // 分区切换：默认只看第一个分区，明细按需展开
  (function () {
    var bar = document.getElementById('@@tabsid@@');
    if (!bar) return;
    var ids = [];
    Array.prototype.forEach.call(bar.querySelectorAll('.dir-pill'), function (b) { ids.push(b.getAttribute('data-sec')); });
    bar.addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('.dir-pill') : null;
      if (!btn) return;
      var id = btn.getAttribute('data-sec');
      Array.prototype.forEach.call(bar.querySelectorAll('.dir-pill'), function (b) { b.classList.toggle('on', b === btn); });
      ids.forEach(function (s) {
        var el = document.getElementById(s);
        if (el) el.classList.toggle('sec-hide', s !== id);
      });
      // 用 replaceState 而不是 location.hash：写 hash 会让浏览器滚动到该元素（又是一次"跳一下"）
      try { history.replaceState(null, '', '#' + id); } catch (err) {}
    });
    var h = (location.hash || '').replace('#', '');
    if (h && document.getElementById(h)) {
      var target = bar.querySelector('[data-sec="' + h + '"]');
      if (target) target.click();
    }
  })();
'''

TAIL = '''</div>
<script src="/sitemap.js"></script>
<script src="/console_top.js"></script>
<script src="/domainnav.js"></script>
</body></html>
'''


def build(title, h1, hint, tabsid, tabs, body_html, extra_js, init_js):
    tabs_html = '\n'.join(
        '    <button type="button" class="dir-pill' + (' on' if i == 0 else '') +
        '" data-sec="' + sec + '">' + lab + '</button>'
        for i, (sec, lab) in enumerate(tabs))
    head = tpl(HEAD, title=title, h1=h1, hint=hint, tabsid=tabsid, tabs=tabs_html)
    js = tpl(JS_COMMON, tabsid=tabsid) + extra_js + '\n' + init_js + '\n</script>\n'
    return head + body_html + '\n' + js + TAIL


# ══════════ ops-intel.html · 情报台 ══════════
# 归属理由：五个区块的共同性质 = 用公开/半公开数据回答「这个 App 值不值得合作」。
#   使用者是 BD 与调研，不产生任何平台动作（不扣费 / 不改投放 / 不动账本）。
INTEL = build(
    title='情报台 · 平台运营',
    h1='情报台',
    hint='用公开与半公开数据回答「这个 App 值不值得合作」。只读，不产生任何平台动作（不扣费 / 不改投放 / 不动账本）；BD 与调研用，不是日常运营。',
    tabsid='intel-tabs',
    tabs=[('sec-sdk', 'App SDK 情报'), ('sec-l1', '商店元数据'),
          ('sec-mkt', '广告主选量'), ('sec-xlink', '跨端关联'), ('sec-assets', '数据资产')],
    body_html=HTML['sdk'] + '\n' + HTML['l1'] + '\n' + HTML['mkt'] + '\n' + HTML['xlink'] + '\n' + HTML['assets'],
    extra_js='\n'.join([JS['sdk'], JS['bd'], JS['l1'], JS['market'], JS['cross'], JS['assets'], JS['crawl']]),
    init_js='''
  var sdkRows = [], sdkStat = null;
  loadSdk(); loadBd(false); loadL1(); loadCross(); loadAssets();
  (function () {   // 广告主选量的品类下拉
    var sel = document.getElementById('mktIndustry');
    if (!sel) return;
    fetch(BASE + '/api/admin/market-intel?industry=', { credentials: 'include' }).then(function (r) { return r.json(); })
      .then(function (d) { (d.industries || []).forEach(function (i) { var o = document.createElement('option'); o.value = i; o.textContent = i; sel.appendChild(o); }); })
      .catch(function () {});
  })();
''')
io.open(os.path.join(PUB, 'ops-intel.html'), 'w', encoding='utf-8').write(INTEL)
print('生成 ops-intel.html')

# ══════════ ops-lab.html · 实验台 ══════════
# 归属理由：三个区块的共同性质 = 验证一个还没有结论的判断，输出是「能不能做 / 值不值得做」。
# 注：loadMixed 引用的 #mixedBody 在原 console.html 里根本不存在（历史遗留死调用），
#     本页补上容器，让它从"永远不显示"变成真的能看。
MIXED_BOX = '''
<div id="sec-mixed" class="sec sec-hide">
  <div class="box">
    <h3>混合变现漏斗</h3>
    <div class="tablewrap">
      <table><thead><tr><th>环节</th><th>曝光</th><th>点击</th><th>转化</th><th>CTR</th><th>CVR</th><th>可靠性</th></tr></thead><tbody id="mixedBody"></tbody></table>
    </div>
    <p class="muted" style="font-size:12px">订阅漏斗与蚕食分析需要自有订阅数据；当前只返回「为什么还没有结论」，不给空壳数字。</p>
  </div>
</div>
'''
LAB = build(
    title='实验台 · 平台运营',
    h1='实验台',
    hint='验证「还没有结论的判断」：能不能做、值不值得做。输出是判断与边界，不是运营动作 —— 每项都写明样本门槛与不可用条件。',
    tabsid='lab-tabs',
    tabs=[('sec-mon', '变现效率基准'), ('sec-mixed', '混合变现漏斗'), ('sec-ai23', '意图推荐 · MVP 沙箱')],
    body_html=HTML['mon'] + '\n' + MIXED_BOX + '\n' + HTML['ai23'],
    extra_js='\n'.join([JS['bench'], JS['p23']]),
    init_js='''
  loadBenchmark(); loadMixed(); loadCoop();
''')
io.open(os.path.join(PUB, 'ops-lab.html'), 'w', encoding='utf-8').write(LAB)
print('生成 ops-lab.html')

# ══════════ 改造 console.html（只留经营总览 5 个区块）═════════════
out = lines[:]

def blank(a, b):
    """把行索引 a..b-1 置为待删除标记"""
    for i in range(a, b):
        out[i] = None

# ① 分区导航里 7 颗情报/实验 pill
blank(find_line('data-sec="sec-sdk"'), find_line('data-sec="sec-ai23"') + 1)
# ② 七个异质区块的 HTML
blank(find_line('<!-- P1：变现效率基准'), find_line('<div id="sec-overview"'))
# ③ 对应 JS
blank(find_line('function sdkChips(list, kind)'), find_line('function rowAdv(c)'))
# ④ 底部：拉情报/实验数据 + 品类下拉（从 loadSdk() 那行到 loadReconAlert() 之前）
blank(find_line('loadSdk();          // 首屏也拉一次'), find_line('loadReconAlert();'))

res = [l for l in out if l is not None]
txt = '\n'.join(res)

# 分区切换数组：只剩 5 个经营对象
txt = txt.replace(
    "['sec-overview', 'sec-adv', 'sec-pub', 'sec-rw', 'sec-acc', 'sec-sdk', 'sec-l1', 'sec-mkt', 'sec-xlink', 'sec-assets', 'sec-mon', 'sec-ai23'].forEach(function (s) {",
    "['sec-overview', 'sec-adv', 'sec-pub', 'sec-rw', 'sec-acc'].forEach(function (s) {")
assert "'sec-ai23'].forEach" not in txt, '分区切换数组替换失败'

# 内存变量：不再有 sdkRows / sdkStat
txt = txt.replace('var advRows = [], pubRows = [], accRows = [], sdkRows = [], sdkStat = null;',
                  'var advRows = [], pubRows = [], accRows = [];')
assert 'sdkStat' not in txt, 'sdkStat 残留'
assert 'loadSdk(' not in txt and 'loadBd(' not in txt and 'loadL1(' not in txt, '仍有情报函数调用'
assert 'loadBenchmark' not in txt and 'loadSandbox' not in txt, '仍有实验函数调用'

# 「怎么用这张台子」里指引到新页面
old_tip = '② <b>看数</b>：概览只留 KPI；明细按上方分区切换，计划/媒体/账号都支持关键词筛选，不再一屏铺满。<br>'
assert old_tip in txt, '提示文案未命中'
txt = txt.replace(old_tip,
    '② <b>看数</b>：概览只留 KPI；明细按上方分区切换，计划/媒体/账号都支持关键词筛选，不再一屏铺满。'
    '<br>　　情报类（App SDK 指纹 / 商店元数据 / 选量 / 跨端关联 / 数据资产）在 '
    '<a href="/ops-intel.html" style="color:#7fd1ff">情报台</a>；'
    '验证类（变现效率基准 / 意图推荐 / MVP 沙箱）在 '
    '<a href="/ops-lab.html" style="color:#7fd1ff">实验台</a>。<br>')

# 页头副标题：说清这一页只管经营对象
old_ts = '<span class="hint" id="ts">加载中…（可见时每 5 秒自动刷新）</span>'
assert old_ts in txt, '时间戳节点未命中'
txt = txt.replace(old_ts,
    '<span class="hint">平台经营对象总览：KPI / 广告主与计划 / 媒体方 / 激励审计 / 账号。（情报与实验已拆到各自页面）</span>'
    '<span class="hint" id="ts">载入中…（可见时每 5 秒自动刷新）</span>')

io.open(SRC, 'w', encoding='utf-8').write(txt)
print('改造 console.html 完成 行数 %d -> %d' % (len(lines), len(txt.split('\n'))))
print('完成')
