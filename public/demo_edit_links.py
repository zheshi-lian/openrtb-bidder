# -*- coding: utf-8 -*-
r"""
public/media-demo.html：按「三条链路」重新串联演示平台
  ① 顶部新增「路线图 / 链路导览」面板：三条链路一句话 + 过滤按钮 + 当前链路说明
  ② 每个模块打上 data-link（adv / dev / ops），并在标题后加「在链路里的位置」标签
  ③ 末尾新增过滤 JS
"""
import io, sys

P = r'd:\训练数据\AI广告\openrtb-bidder\public\media-demo.html'
text = io.open(P, encoding='utf-8').read()
REPL = []

# ---------- 1. 顶部链路导览面板（放在第一个 .wrap 内、配置面板之前） ----------
REPL.append((
"""<div class="wrap">
  <!-- 配置 -->""",
"""<div class="wrap">
  <!-- 路线图：三条链路导览 -->
  <div class="panel" id="linkNav" style="border-color:#1e3a5f;background:linear-gradient(180deg,rgba(56,189,248,.08),transparent)">
    <h3 style="margin:0 0 6px">路线图：这一页在演示什么 <span class="tag">按链路看</span></h3>
    <div class="sub" style="font-size:12px">
      整个平台只有三条链路：<b>① 广告主链路</b>（花钱买用户）、<b>② 开发者链路</b>（把流量卖钱）、<b>③ 运营管理链路</b>（把两边的钱和数对平）。
      点下面的按钮，只高亮该链路涉及的模块；每个模块的标题后面标了它在链路里的位置。
    </div>
    <div class="row" style="margin:10px 0;display:flex;gap:8px;flex-wrap:wrap">
      <button data-filter="all">全部</button>
      <button class="ghost" data-filter="dev">① 开发者链路 · 把流量卖钱</button>
      <button class="ghost" data-filter="adv">② 广告主链路 · 花钱买用户</button>
      <button class="ghost" data-filter="ops">③ 运营管理链路 · 把账算平</button>
    </div>
    <div id="linkDesc" class="sub" style="font-size:12px"></div>
  </div>

  <!-- 配置 -->"""))

# ---------- 2. 各模块：data-link + 链路位置标签 ----------
REPL.append((
"""  <div class="panel">
    <div class="row" style="margin-bottom:10px">
      <label>平台地址</label>""",
"""  <div class="panel" data-link="dev">
    <h3 style="margin:0 0 6px">⓪ 接入与入驻 <span class="tag">开发者链路 · 第 1 步</span></h3>
    <div class="row" style="margin-bottom:10px">
      <label>平台地址</label>"""))

REPL.append((
"""  <div class="panel" style="margin-bottom:14px;border-color:#2f6d4d;background:linear-gradient(180deg,rgba(52,211,153,.06),transparent)">
    <h3 style="margin:0 0 6px">① 你的收入怎么来的：收入 = 展示次数 × 填充率 × eCPM <span class="tag">媒体价值主线</span></h3>""",
"""  <div class="panel" data-link="dev" style="margin-bottom:14px;border-color:#2f6d4d;background:linear-gradient(180deg,rgba(52,211,153,.06),transparent)">
    <h3 style="margin:0 0 6px">① 你的收入怎么来的：收入 = 展示次数 × 填充率 × eCPM <span class="tag">媒体价值主线</span> <span class="tag">开发者链路 · 结果口径</span></h3>"""))

REPL.append((
"""  <div class="panel">
    <h3 style="margin:0 0 8px">② Prebid.js 头部竞价 <span class="tag">开发者侧 · 抬高出价</span>""",
"""  <div class="panel" data-link="dev">
    <h3 style="margin:0 0 8px">② Prebid.js 头部竞价 <span class="tag">开发者侧 · 抬高出价</span> <span class="tag">开发者链路 · 第 3 步（多买方竞价）</span>"""))

REPL.append((
"""  <div class="panel">
    <h3 style="margin:0 0 8px">③ eCPM' 排序机制 <span class="tag">决定你的广告位卖给谁</span></h3>""",
"""  <div class="panel" data-link="dev adv">
    <h3 style="margin:0 0 8px">③ eCPM' 排序机制 <span class="tag">决定你的广告位卖给谁</span> <span class="tag">开发者链路 · 第 4 步（排序选谁）</span> <span class="tag">广告主链路 · 第 3 步（出价怎么算）</span></h3>"""))

REPL.append((
"""  <div class="panel" style="margin-bottom:14px">
    <h3 style="margin:0 0 6px">④ 广告形式（你的库存：16 种形态，激励广告只是其中一种）</h3>""",
"""  <div class="panel" data-link="dev" style="margin-bottom:14px">
    <h3 style="margin:0 0 6px">④ 广告形式（你的库存：16 种形态，激励广告只是其中一种） <span class="tag">开发者链路 · 第 2 步（广告位/库存）</span></h3>"""))

REPL.append((
"""  <div class="panel" style="margin:16px 0 14px">
    <h3 style="margin:0 0 6px">④-B AI 应用原生广告 · 由「实时意图 + 交互特征」决定推什么、何时推 <span class="tag">意图识别优势</span></h3>""",
"""  <div class="panel" data-link="dev" style="margin:16px 0 14px">
    <h3 style="margin:0 0 6px">④-B AI 应用原生广告 · 由「实时意图 + 交互特征」决定推什么、何时推 <span class="tag">意图识别优势</span> <span class="tag">开发者链路 · 第 2 步（AI 场景库存）</span></h3>"""))

REPL.append((
"""    <div class="panel">
      <h3 style="margin:0 0 8px">🛡 设备指纹层（反"多设备农场化"）</h3>""",
"""    <div class="panel" data-link="ops">
      <h3 style="margin:0 0 8px">🛡 设备指纹层（反"多设备农场化"） <span class="tag">运营链路 · 反作弊</span></h3>"""))

REPL.append((
"""    <div class="panel">
      <h3 style="margin:0 0 8px">👁 OMID / 可见性测量（VAST 4.0 标配）</h3>""",
"""    <div class="panel" data-link="ops">
      <h3 style="margin:0 0 8px">👁 OMID / 可见性测量（VAST 4.0 标配） <span class="tag">运营链路 · 计量</span></h3>"""))

REPL.append((
"""    <div class="panel">
      <h3 style="margin:0 0 8px">📋 完整体验汇总</h3>""",
"""    <div class="panel" data-link="ops">
      <h3 style="margin:0 0 8px">📋 完整体验汇总 <span class="tag">运营链路 · 全链路留痕</span></h3>"""))

REPL.append((
"""  <div class="panel">
    <h3 style="margin:0 0 8px">⑤ 外部需求方(DSP)接入 <span class="tag">谁在买你的流量</span></h3>""",
"""  <div class="panel" data-link="adv">
    <h3 style="margin:0 0 8px">⑤ 外部需求方(DSP)接入 <span class="tag">谁在买你的流量</span> <span class="tag">广告主链路 · 买方进场</span></h3>"""))

REPL.append((
"""  <div class="panel">
    <h3 style="margin:0 0 8px">⑥ 能力矩阵 · 风控与结算可信度 <span class="tag">收入是否稳定可信</span></h3>""",
"""  <div class="panel" data-link="ops">
    <h3 style="margin:0 0 8px">⑥ 能力矩阵 · 风控与结算可信度 <span class="tag">收入是否稳定可信</span> <span class="tag">运营链路 · 结算与对账</span></h3>"""))

REPL.append((
"""  <div class="panel">
    <h3 style="margin:0 0 8px">📜 事件日志</h3>""",
"""  <div class="panel" data-link="ops">
    <h3 style="margin:0 0 8px">📜 事件日志 <span class="tag">运营链路 · 每一笔可追溯</span></h3>"""))

# ---------- 3. 过滤 JS ----------
REPL.append((
"""if($('#hbRun')) $('#hbRun').onclick=runHeaderBidding;
</script>""",
"""if($('#hbRun')) $('#hbRun').onclick=runHeaderBidding;

/* ===== 链路导览：按「广告主 / 开发者 / 运营管理」三条链路过滤 ===== */
const LINK_DESC = {
  all: '全部模块。第一次看建议按「开发者链路」从头走一遍：接入 → 广告位 → 多买方竞价 → 排序 → 展示计量 → 结算；再切到「广告主链路」看买方怎么出价，最后切「运营管理链路」看账怎么对平。',
  dev: '<b>开发者链路（把流量卖钱）：</b>接 SDK → 用户触发广告位 → 一次请求多家买方同时竞价 → eCPM′ 最高者胜出 → 展示与可见性计量 → 月结分成 70–80% → 收益可 1:1.2 转为投放额度。<b>人话：</b>一次请求让所有买家抢，谁给得多谁上，月底分账。<b>本页对应：</b>⓪ 接入与入驻、① 收入公式、④/④-B 广告位与形态、② 头部竞价、③ 排序。',
  adv: '<b>广告主链路（花钱买用户）：</b>充值 → 建计划定目标价 → 竞价（模型判断「这个人值不值」）→ eCPM′ 最高者胜出、只按第二名扣钱（二价）→ 归因回传 → 报表对账 → 越投越准。<b>人话：</b>你给预算和目标，我们帮你买到人，只按第二名扣钱，每一笔都能查。<b>本页对应：</b>③ 排序（出价怎么算）、⑤ 外部买方进场。',
  ops: '<b>运营管理链路（把账算平）：</b>准入与合规 → 反作弊 → 模型门禁 → 双端账本 → 增量证明 → 结算风控。<b>人话：</b>广告生意最容易扯皮的是「数对不上」——我们用两个账本 + 三种增量实验把数和钱都对平。<b>本页对应：</b>设备指纹、OMID 可见性、⑥ 风控与结算可信度、事件日志。'
};
function setLinkFilter(k){
  var nodes = document.querySelectorAll('[data-link]');
  for (var i=0;i<nodes.length;i++){
    var el = nodes[i];
    var tags = (el.getAttribute('data-link')||'').split(/\\s+/);
    var on = (k === 'all') || (tags.indexOf(k) >= 0);
    el.style.transition = 'opacity .18s';
    el.style.opacity = on ? '1' : '0.25';
  }
  var d = document.getElementById('linkDesc');
  if (d) d.innerHTML = LINK_DESC[k] || '';
  var btns = document.querySelectorAll('#linkNav [data-filter]');
  for (var j=0;j<btns.length;j++){
    var b = btns[j];
    if (b.getAttribute('data-filter') === k) { b.classList.remove('ghost'); }
    else { b.classList.add('ghost'); }
  }
}
(function(){
  var btns = document.querySelectorAll('#linkNav [data-filter]');
  for (var i=0;i<btns.length;i++){
    btns[i].onclick = function(){ setLinkFilter(this.getAttribute('data-filter')); };
  }
  setLinkFilter('all');
})();
</script>"""))

fails = []
for old, new in REPL:
    if old not in text:
        fails.append(old[:70])
        continue
    text = text.replace(old, new, 1)

if fails:
    print('FAILED:')
    for f in fails:
        print('  -', repr(f))
    sys.exit(1)

io.open(P, 'w', encoding='utf-8', newline='').write(text)
print('demo updated ->', P)
print('data-link count:', text.count('data-link='))
print('linkNav:', 'id="linkNav"' in text, '| setLinkFilter:', text.count('setLinkFilter'))
